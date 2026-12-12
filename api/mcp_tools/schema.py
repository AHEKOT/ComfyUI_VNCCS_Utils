"""Shared MCP input schemas."""


def schema(kind, **keywords):
    return {"type": kind, **keywords}


def choice(*values):
    return schema("string", enum=values)


STRING = schema("string", minLength=1, maxLength=4096)
INDEX = schema("integer", minimum=0)
