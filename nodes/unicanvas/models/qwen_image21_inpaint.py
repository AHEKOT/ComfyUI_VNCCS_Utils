"""Gradient masks and masked rectified-flow sampling for Qwen-Image-2.1."""

from __future__ import annotations

import math

import numpy as np
import torch
from PIL import Image

from ..imaging import _pil_to_mask_image
from ..masking import _gaussian_kernel, _max_filter2d_weighted


# Qwen/Qwen-Image-2.1-Turbo model_index.json sample_sigmas.
OFFICIAL_TURBO_SIGMAS = (1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568)
MAX_INPAINT_BLEND_PX = 8


def prepare_inpaint_masks(mask: Image.Image, size: tuple[int, int], output_size: tuple[int, int], edge_size: int, fade: int):
    """Use a gradient for sampling and feather the original mask in output pixels."""
    width, height = size
    coverage = _pil_to_mask_image(mask)
    work_mask = coverage.resize(size, Image.Resampling.BILINEAR)
    gradient = np.asarray(work_mask.resize((width // 8, height // 8), Image.Resampling.BILINEAR))
    if not gradient.any() and coverage.getbbox():
        raise ValueError("The mask is too small at this inference size. Increase Inference scale.")
    radius = max(0, edge_size // 8)
    if radius:
        weights = torch.tensor(gradient, dtype=torch.float32)
        gradient = _max_filter2d_weighted(weights, _gaussian_kernel(radius)).numpy().astype(np.uint8)

    # The native sampler resizes this 8 px grid to the Qwen VAE's 16 px grid.
    denoise_mask = Image.fromarray(gradient)
    output_coverage = coverage.resize(output_size, Image.Resampling.NEAREST)
    paste = np.where(np.asarray(output_coverage) > 0, 255, 0).astype(np.uint8)
    fade = min(fade, MAX_INPAINT_BLEND_PX)
    if fade <= 1 or not output_coverage.getbbox():
        return denoise_mask, Image.fromarray(paste)

    import cv2

    distance = cv2.distanceTransform(255 - paste, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    band = (distance > 0) & (distance < fade)
    if band.any():
        curve = np.polyfit([0, 1 / fade, 0.2, 0.8, 1], [0, 0, 0.2, 0.9, 1], 3)
        feather = np.clip(np.polyval(curve, distance[band] / fade), 0, 1)
        paste[band] = 255 - (255 * feather).astype(np.uint8)
    return denoise_mask, Image.fromarray(paste)


def base_inpaint_sigmas(steps: int, image_tokens: int) -> torch.Tensor:
    """Qwen's resolution-dependent flow schedule."""
    if steps < 1:
        raise ValueError("Qwen inpaint requires at least one step.")
    if steps == 1:
        return torch.tensor([1.0, 0.0])
    mu = 0.5 + (min(image_tokens, 8192) - 256) * (0.4 / (8192 - 256))
    shift = math.exp(mu)
    timesteps = torch.linspace(1.0, 1.0 / steps, steps, dtype=torch.float64)
    sigmas = shift / (shift + timesteps.reciprocal() - 1)
    sigmas = 1 - (1 - sigmas) * (0.98 / (1 - sigmas[-1]))
    return torch.cat((sigmas.float(), torch.zeros(1)))


def official_turbo_inpaint_sigmas(steps: int) -> torch.Tensor:
    if steps < 1:
        raise ValueError("Qwen inpaint requires at least one step.")
    last = len(OFFICIAL_TURBO_SIGMAS) - 1
    sigmas = np.interp(np.linspace(0, last, steps), np.arange(last + 1), OFFICIAL_TURBO_SIGMAS)
    return torch.tensor([*sigmas, 0.0], dtype=torch.float32)


class Qwen21InpaintSampler:
    def sample(self, model, sigmas, extra_args, callback, noise, latent_image=None, denoise_mask=None, disable_pbar=False):
        if latent_image is None or denoise_mask is None:
            raise ValueError("Qwen inpaint requires an encoded source and a denoise mask.")
        x = torch.lerp(latent_image, noise, sigmas[0])
        batch_ones = x.new_ones(x.shape[0])
        total = len(sigmas) - 1
        # Comfy repeats the spatial mask across channels.
        weights = denoise_mask[:, :1]
        for index in range(total):
            sigma, next_sigma = sigmas[index], sigmas[index + 1]
            denoised = model(x, sigma * batch_ones, **extra_args)
            # Comfy returns an x0 prediction. Convert it back to Euler's flow update.
            proposal = x + (next_sigma - sigma) * ((x - denoised) / sigma)
            active = weights >= next_sigma + 1e-4
            x = torch.where(active, proposal, torch.lerp(latent_image, noise, next_sigma))
            if callback is not None:
                callback(index, torch.where(active, denoised, latent_image), x, total)
        return x
