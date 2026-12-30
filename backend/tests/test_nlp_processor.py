import unittest

from app.services.nlp_processor import analyze_text, extract_tasks_and_events


class IntelligenceExtractionTests(unittest.TestCase):
    def test_incomplete_task_fragments_are_ignored(self):
        result = extract_tasks_and_events(
            "Need to. We should submit the signed project brief before Friday."
        )
        self.assertEqual(len(result["tasks"]), 1)
        self.assertIn("signed project brief", result["tasks"][0]["text"])

    def test_dates_are_contextual_and_related_to_tasks(self):
        result = analyze_text(
            "Please send the final report by March 12, 2027, assigned to Mira Patel."
        )
        self.assertEqual(result["dates"][0]["parsed_date"], "2027-03-12")
        self.assertTrue(result["dates"][0]["related_tasks"])
        self.assertEqual(result["tasks"][0]["assignee"], "Mira Patel")
        self.assertIn("March 12, 2027", result["dates"][0]["context"])

    def test_ambiguous_numeric_dates_are_not_given_a_made_up_order(self):
        result = analyze_text("The review is scheduled for 05/06/2027.")
        self.assertIsNone(result["dates"][0]["parsed_date"])


if __name__ == "__main__":
    unittest.main()
