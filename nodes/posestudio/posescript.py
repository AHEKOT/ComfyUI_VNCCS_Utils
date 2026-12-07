"""Inference for NAVER's PoseScript static text-to-pose checkpoint."""

import logging
import shutil
import tempfile
from hashlib import file_digest
from pathlib import Path
from threading import Lock
from zipfile import ZIP_STORED, ZipFile


MAX_PROMPT_CHARS = 2000
# PoseScript research weights, published by NAVER. See naver/posescript for terms.
_MODEL_NAME = "gen_distilbert_dataPSA2ftPSH2"
_MODEL_URL = f"https://download.europe.naverlabs.com/ComputerVision/PoseFix/{_MODEL_NAME}.zip"
_MODEL_SHA256 = "33ae2d6d76a3896db10d12def5121a12a5b8915291708580ba451d03b03fc1eb"
_TOKENIZER_REPO = "distilbert/distilbert-base-uncased"
_TOKENIZER_REVISION = "12040accade4e8a0f71eabdb258fecc2e7e948be"
_TRAINING_METADATA_OFFSET = 39666
_MODEL_LOCK = Lock()
_model = None
_log = logging.getLogger(__name__)


def _write_weights_checkpoint(release_path, work_dir, destination):
    # The pinned release contains a PyTorch archive with training arguments
    # after the model state. Keep the model tensors and omit all trailing
    # training metadata before passing the archive to the weights-only loader.
    original = work_dir / "original.pth"
    with ZipFile(release_path) as release:
        with release.open(f"{_MODEL_NAME}/seed1/checkpoint_best.pth") as source, original.open("wb") as output:
            shutil.copyfileobj(source, output)

    with ZipFile(original) as source, ZipFile(destination, "w", compression=ZIP_STORED) as output:
        metadata = source.read("archive/data.pkl")
        if metadata[_TRAINING_METADATA_OFFSET:_TRAINING_METADATA_OFFSET + 9] != b"X\x04\x00\x00\x00args":
            raise ValueError("Unexpected PoseScript checkpoint layout.")
        # Complete the top-level dictionary and end the tensor metadata stream.
        output.writestr("archive/data.pkl", metadata[:_TRAINING_METADATA_OFFSET] + b"u.")
        for entry in source.infolist():
            name = entry.filename
            if name == "archive/version" or (name.startswith("archive/data/") and name[13:].isdigit()):
                with source.open(entry) as storage, output.open(name, "w") as target:
                    shutil.copyfileobj(storage, target)


def _checkpoint_path(torch, model_dir):
    cached = model_dir / "posescript-weights.pth"
    if cached.is_file():
        return cached

    model_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=model_dir) as directory:
        work_dir = Path(directory)
        release = model_dir / f"{_MODEL_NAME}.zip"
        if release.is_file():
            with release.open("rb") as contents:
                if file_digest(contents, "sha256").hexdigest() != _MODEL_SHA256:
                    raise ValueError("PoseScript archive does not match the published model version.")
        else:
            _log.info("Downloading the PoseScript model to %s", model_dir)
            release = work_dir / "release.zip"
            torch.hub.download_url_to_file(_MODEL_URL, str(release), hash_prefix=_MODEL_SHA256)
        weights = work_dir / cached.name
        _write_weights_checkpoint(release, work_dir, weights)
        weights.replace(cached)
    return cached


def _load_model():
    import folder_paths
    import torch
    from huggingface_hub import hf_hub_download
    from transformers import DistilBertConfig, DistilBertModel, PreTrainedTokenizerFast

    model_dir = Path(folder_paths.models_dir) / "posescript"
    checkpoint = _checkpoint_path(torch, model_dir)
    state = torch.load(checkpoint, map_location="cpu", weights_only=True)["model"]

    def text_asset(filename):
        return hf_hub_download(
            repo_id=_TOKENIZER_REPO, filename=filename, revision=_TOKENIZER_REVISION, token=False,
        )

    tokenizer = PreTrainedTokenizerFast(tokenizer_file=text_asset("tokenizer.json"), model_max_length=512)
    encoder = DistilBertModel(DistilBertConfig.from_json_file(text_asset("config.json")))
    nn = torch.nn
    transformer = nn.TransformerEncoder(
        nn.TransformerEncoderLayer(d_model=512, nhead=4, dim_feedforward=1024, activation="gelu"),
        num_layers=4,
        enable_nested_tensor=False,
    )
    decoder = nn.Sequential(
        nn.Linear(32, 512), nn.LeakyReLU(), nn.Identity(),
        nn.Linear(512, 512), nn.LeakyReLU(), nn.Linear(512, 52 * 6),
    )
    for module, prefix in (
        (encoder, "text_encoder.pretrained_text_encoder."),
        (transformer, "text_encoder.transformer_encoder."),
        (decoder, "pose_decoder.decoder."),
    ):
        module.load_state_dict({name[len(prefix):]: value for name, value in state.items() if name.startswith(prefix)})
        module.eval()

    projection = (state["text_encoder.projection.1.weight"], state["text_encoder.projection.1.bias"])
    latent_mean = (state["text_encoder.output_layer.mu.weight"], state["text_encoder.output_layer.mu.bias"])
    positions = state["text_encoder.positional_encoding.pe"]
    return tokenizer, encoder, projection, positions, transformer, latent_mean, decoder


def generate_pose_rotations(prompt):
    """Generate 52 local SMPL-H rotations using the text-conditioned latent mean."""
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
        raise ValueError(f"PoseScript requires a prompt of 1 to {MAX_PROMPT_CHARS} characters.")

    import torch
    from torch.nn import functional as F

    global _model
    with _MODEL_LOCK, torch.inference_mode():
        if _model is None:
            _model = _load_model()
        tokenizer, encoder, projection, positions, transformer, latent_mean, decoder = _model
        tokens = tokenizer(prompt.strip(), max_length=512, truncation=True, return_tensors="pt")
        features = encoder(input_ids=tokens.input_ids, attention_mask=tokens.attention_mask).last_hidden_state
        features = F.linear(features.relu(), *projection).transpose(0, 1)
        pooled = transformer(features + positions[:features.shape[0]]).mean(dim=0)
        rotations_6d = decoder(F.linear(pooled, *latent_mean)).reshape(52, 3, 2)
        first = F.normalize(rotations_6d[..., 0], dim=-1)
        second = rotations_6d[..., 1]
        second = F.normalize(second - (first * second).sum(dim=-1, keepdim=True) * first, dim=-1)
        rotations = torch.stack((first, second, torch.cross(first, second, dim=-1)), dim=-1)
        if not torch.isfinite(rotations).all():
            raise RuntimeError("PoseScript returned invalid joint rotations.")
        return rotations.tolist()
