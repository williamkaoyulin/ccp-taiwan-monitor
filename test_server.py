import unittest

import server


class RadarRulesTest(unittest.TestCase):
    def test_traditional_query_is_simplified(self):
        self.assertEqual(server.simplify("台灣軍演與對台政策"), "台湾军演与对台政策")

    def test_spam_and_weather_false_positive_are_rejected(self):
        self.assertFalse(server.indexed_result_matches("亞美體育 app 官網下載", "", "涉台", "官方媒體", "gmw.cn"))
        self.assertFalse(server.indexed_result_matches("福建多舉措應對颱風", "", "對台", "官方媒體", "gmw.cn"))

    def test_cross_strait_military_signal_is_accepted(self):
        self.assertTrue(server.indexed_result_matches("東部戰區發布台島周邊聯合演訓", "", "台灣 軍演", "軍方發布", "81.cn"))

    def test_unrelated_military_story_is_rejected(self):
        self.assertFalse(server.indexed_result_matches("中俄海上聯合演習舉行", "", "台灣 軍演", "官方媒體", "news.cn"))

    def test_deduplicate_is_stable(self):
        items = [
            {"title": "國台辦：兩岸交流", "domain": "國台辦", "sourceType": "政府機關", "seendate": "20260710T000000Z", "url": "https://a.example/1"},
            {"title": "國台辦：兩岸交流", "domain": "國台辦", "sourceType": "政府機關", "seendate": "20260710T000000Z", "url": "https://a.example/2"},
            {"title": "東部戰區涉台發布", "domain": "中國軍網", "sourceType": "軍方發布", "seendate": "20260711T000000Z", "url": "https://b.example/1"},
        ]
        result = server.deduplicate(items)
        self.assertEqual([item["title"] for item in result], ["東部戰區涉台發布", "國台辦：兩岸交流"])


if __name__ == "__main__":
    unittest.main()
