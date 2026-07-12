import unittest
from unittest.mock import patch

import server


class RadarRulesTest(unittest.TestCase):
    def setUp(self):
        with server.CACHE_LOCK:
            server.SEARCH_CACHE.clear()

    def test_traditional_query_is_simplified(self):
        self.assertEqual(server.simplify("台灣軍演與對台政策"), "台湾军演与对台政策")

    def test_priority_traditional_terms_are_fully_simplified(self):
        self.assertEqual(
            server.simplify("聯合利劍 賴清德 海警執法"),
            "联合利剑 赖清德 海警执法",
        )

    def test_joined_query_terms_are_split_and_match_social_text(self):
        self.assertEqual(server.query_tokens("台灣軍演"), ["军演"])
        self.assertEqual(server.query_tokens("東部戰區台灣"), ["东部战区"])
        self.assertTrue(
            server.social_matches(
                "東部戰區在台島周邊組織聯合利劍演習",
                "台灣軍演",
            )
        )
        self.assertTrue(server.social_matches("發布涉台聲明", "涉台"))

    def test_spam_and_weather_false_positive_are_rejected(self):
        self.assertFalse(server.indexed_result_matches("亞美體育 app 官網下載", "", "涉台", "官方媒體", "gmw.cn"))
        self.assertFalse(server.indexed_result_matches("福建多舉措應對颱風", "", "對台", "官方媒體", "gmw.cn"))

    def test_cross_strait_military_signal_is_accepted(self):
        self.assertTrue(server.indexed_result_matches("東部戰區發布台島周邊聯合演訓", "", "台灣 軍演", "軍方發布", "81.cn"))
        self.assertTrue(server.indexed_result_matches("外交部發布涉台聲明", "", "涉台", "官方媒體", "news.cn"))

    def test_unrelated_military_story_is_rejected(self):
        self.assertFalse(server.indexed_result_matches("中俄海上聯合演習舉行", "", "台灣 軍演", "官方媒體", "news.cn"))

    def test_eastern_theater_name_alone_is_not_a_taiwan_signal(self):
        self.assertFalse(server.indexed_result_matches("東部戰區總醫院推動外科治療", "", "東部戰區 台灣", "官方媒體", "news.cn"))

    def test_official_homepage_title_is_not_treated_as_an_article(self):
        self.assertFalse(server.indexed_result_matches("中共中央台灣工作辦公室", "", "台獨", "政府機關", "gwytb.gov.cn"))

    def test_publication_day_uses_utc_plus_eight_calendar_day(self):
        seen = server.to_seen("Sun, 12 Jul 2026 00:30:00 +0800")
        self.assertEqual(seen, "20260711T163000Z")
        publication_day = server.publication_day_from_seen(seen)
        self.assertEqual(publication_day, "2026-07-12")
        self.assertTrue(server.in_range(publication_day, "2026-07-12", "2026-07-12"))
        self.assertFalse(server.in_range(publication_day, "2026-07-11", "2026-07-11"))

    def test_publication_day_includes_both_local_day_boundaries(self):
        cases = (
            ("2026-07-12T00:00:00+08:00", "2026-07-12"),
            ("2026-07-12T23:59:59+08:00", "2026-07-12"),
            ("2026-07-13T00:00:00+08:00", "2026-07-13"),
            ("2026-07-12T00:00:00", "2026-07-12"),
        )
        for published, expected_day in cases:
            with self.subTest(published=published):
                seen = server.to_seen(published)
                self.assertEqual(server.publication_day_from_seen(seen), expected_day)
        first_day = server.publication_day_from_seen(server.to_seen(cases[0][0]))
        last_day = server.publication_day_from_seen(server.to_seen(cases[1][0]))
        next_day = server.publication_day_from_seen(server.to_seen(cases[2][0]))
        self.assertTrue(server.in_range(first_day, "2026-07-12", "2026-07-12"))
        self.assertTrue(server.in_range(last_day, "2026-07-12", "2026-07-12"))
        self.assertFalse(server.in_range(next_day, "2026-07-12", "2026-07-12"))

    def test_deduplicate_preserves_same_title_from_different_sources(self):
        items = [
            {"title": "同一則官方內容", "domain": "東部戰區（微博）", "sourceDomain": "weibo.com", "accountUid": "7483054836", "sourceType": "官方社群", "seendate": "20260710T000000Z", "url": "https://weibo.com/7483054836/POSTA"},
            {"title": "同一則官方內容", "domain": "中國軍號（微博）", "sourceDomain": "weibo.com", "accountUid": "7739029497", "sourceType": "官方社群", "seendate": "20260710T000000Z", "url": "https://weibo.com/7739029497/POSTB"},
        ]
        result = server.deduplicate(items)
        self.assertEqual(len(result), 2)
        self.assertEqual({item["accountUid"] for item in result}, {"7483054836", "7739029497"})

    def test_deduplicate_removes_same_url_from_same_source(self):
        items = [
            {"title": "東部戰區涉台發布", "domain": "東部戰區（微博）", "sourceDomain": "weibo.com", "accountUid": "7483054836", "sourceType": "官方社群", "seendate": "20260711T010000Z", "url": "https://weibo.com/7483054836/POSTA"},
            {"title": "東部戰區涉台發布（重複）", "domain": "東部戰區（微博）", "sourceDomain": "weibo.com", "accountUid": "7483054836", "sourceType": "官方社群", "seendate": "20260711T000000Z", "url": "https://weibo.com/7483054836/POSTA#reply"},
        ]
        result = server.deduplicate(items)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["url"], "https://weibo.com/7483054836/POSTA")

    @patch("server.google_group_search", return_value=[])
    def test_news_search_adds_two_manual_weibo_coverage_rows_without_warning(self, mocked_google):
        result = server.news_search("台灣軍演", "2026-07-01", "2026-07-12")

        self.assertEqual(mocked_google.call_count, len(server.SEARCH_GROUPS))
        manual_rows = [row for row in result["coverage"] if row["status"] == "manual"]
        self.assertEqual(len(manual_rows), 2)
        expected_urls = {
            account["name"] + "微博": account["officialUrl"]
            for account in server.WEIBO_ACCOUNTS
        }
        self.assertEqual(
            {row["name"]: row["officialUrl"] for row in manual_rows},
            expected_urls,
        )
        self.assertTrue(all(row["category"] == "官方社群" for row in manual_rows))
        self.assertTrue(all(row["count"] == 0 for row in manual_rows))
        self.assertEqual(result["warnings"], [])


if __name__ == "__main__":
    unittest.main()
