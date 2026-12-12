"""MCP providers and connection paths. Keep SDK imports lazy during ComfyUI startup."""

from . import flow, unicanvas

PROVIDERS = (flow, unicanvas)
MODES = frozenset(mode for provider in PROVIDERS for mode in provider.MODES)
ENDPOINT = "/vnccs/mcp"
LEGACY_ENDPOINT = "/vnccs/unicanvas/mcp"
