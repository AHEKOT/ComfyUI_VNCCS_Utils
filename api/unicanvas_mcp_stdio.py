"""Compatibility entry point for clients configured with the original script path."""

if __name__ == "__main__":
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from vnccs_mcp_stdio import cli

    cli(legacy=True)
