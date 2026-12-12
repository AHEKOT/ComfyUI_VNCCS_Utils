"""VNCCS Flow MCP tools."""

from .schema import INDEX, choice, schema

MODES = ("flow",)


def register(declare):
    declare("flow", "Control a VNCCS Flow session. Inspect for revision, progress, refs and plans. Preview by stage, "
            "parent index (detail) and layer index. Analyze creates a local plan. Decompose an existing portrait "
            "(head), full pose (body) or one detail parent "
            "with an explicit ordered plan including background last, or its reviewed local plan. Body requires a "
            "head guide. Mutations require revision. Poll inspect until idle. Export downloads the PSD in the editor.",
            ("action",), action=choice("inspect", "preview", "analyze", "generate", "stop", "export"),
            stage=choice("full", "head", "body", "detail", "result"), parent=INDEX, index=INDEX,
            model=choice("standard", "turbo", "turbo_v2"), max_side=schema("integer", minimum=64, maximum=2048),
            layers=schema("array", minItems=2, maxItems=16, items=schema("object", additionalProperties=False,
                required=["name", "description", "role"], properties={
                    "name": schema("string", minLength=1, maxLength=160),
                    "description": schema("string", minLength=1, maxLength=1024),
                    "role": choice("part", "head", "discard", "background"),
                    "split": schema("string", minLength=1, maxLength=100)})))
