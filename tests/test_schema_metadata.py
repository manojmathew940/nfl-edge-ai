from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from app.analytics.schema_metadata import render_schema_guides, render_view_schema_guide


class SchemaMetadataTest(unittest.TestCase):
    def test_render_view_schema_guide_includes_columns(self) -> None:
        guide = render_view_schema_guide("plays")

        self.assertIn("Approved view: nfl_plays", guide)
        self.assertIn("- season (integer): NFL season.", guide)
        self.assertIn(
            "- posteam (string): Team in possession on the play.",
            guide,
        )
        self.assertNotIn("bills_on_offense", guide)
        self.assertIn(
            "- explosive_play (boolean): True for explosive plays",
            guide,
        )
        self.assertIn(
            "- lateral_receiver_player_name (string): Player name for the player credited with lateral receiving yards.",
            guide,
        )

    def test_render_schema_guides_matches_single_guide_for_one_dataset(self) -> None:
        self.assertEqual(
            render_schema_guides(["plays"]), render_view_schema_guide("plays")
        )

    def test_guides_include_usage_notes(self) -> None:
        guide = render_view_schema_guide("player_weekly")

        self.assertIn("Approved view: nfl_player_weekly", guide)
        self.assertIn("\nUsage notes:\n- Filter season_type explicitly", guide)
        self.assertIn(
            "use only play_type IN ('pass', 'run')", render_view_schema_guide("plays")
        )

    def test_guide_lists_loaded_seasons(self) -> None:
        with TemporaryDirectory() as directory:
            data_dir = Path(directory)
            for name in ["nfl_plays_2024.parquet", "nfl_plays_2025.parquet", "nfl_plays_2023_old.parquet"]:
                (data_dir / name).touch()
            with patch("app.data_foundation.datasets.PROCESSED_DATA_DIR", data_dir):
                self.assertIn("Seasons loaded: 2024-2025.", render_view_schema_guide("plays"))
                self.assertNotIn("Seasons loaded", render_view_schema_guide("player_weekly"))


if __name__ == "__main__":
    unittest.main()
