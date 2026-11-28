"""Render each dataset's schema YAML as the text guide the SQL LLM sees."""

from __future__ import annotations

from app.data_foundation.datasets import get_dataset


def render_view_schema_guide(dataset_name: str) -> str:
    spec = get_dataset(dataset_name)
    schema = spec.schema

    lines = [
        f"Approved view: {spec.view_name}",
        f"Description: {schema.get('description', '')}",
        f"Grain: {schema.get('grain', '')}",
    ]
    seasons = spec.processed_seasons()
    if seasons:
        lines.append(
            f"Seasons loaded: {_format_seasons(seasons)}. The latest season may be "
            "in progress; its weeks so far are in the data."
        )
    lines += ["", "Columns:"]

    for column_name, metadata in spec.columns.items():
        description = metadata.get("description", "")
        lines.append(f"- {column_name} ({metadata['type']}): {description}")

    usage_notes = schema.get("usage_notes", [])
    if usage_notes:
        lines += ["", "Usage notes:"] + [f"- {note}" for note in usage_notes]

    return "\n".join(lines).strip()


def _format_seasons(seasons: list[int]) -> str:
    if seasons == list(range(seasons[0], seasons[-1] + 1)):
        return f"{seasons[0]}-{seasons[-1]}"
    return ", ".join(str(season) for season in seasons)


def render_schema_guides(dataset_names: list[str]) -> str:
    """Render guides for the datasets available to one SQL generation request."""
    return "\n\n".join(render_view_schema_guide(name) for name in dataset_names)
