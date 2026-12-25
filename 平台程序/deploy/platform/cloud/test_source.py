from io import BytesIO
import unittest
from unittest.mock import Mock, patch
import github_source as src


F, B = "a" * 40, "b" * 40


def run(branch, sha, path, num):
    return dict(head_repository={"id": src.REPO_ID}, head_sha=sha, head_branch=branch, event="push",
                status="completed", conclusion="success", path=".github/workflows/" + path + ".yml",
                id=num, run_attempt=1, created_at="2026-12-20T00:01:00Z")


class Origin(unittest.TestCase):
    def setUp(self):
        self.ci = run("main", F, "frontend-ci", 6)
        self.pair = run("backend-main", B, "paired-release", 7)
        self.results = [self.ci, run("backend-main", B, "backend-ci", 8), self.pair]
        self.artifact = dict(name="delivery-lite", expired=False, size_in_bytes=60, id=20,
                             digest="sha256:" + "a" * 64, workflow_run={"id": 7, "head_sha": B})
        self.artifacts = [self.artifact]
        self.api = Mock()
        self.api.listing.side_effect = lambda path, field: (self.artifacts if field=="artifacts"
                                                           else [w for w in self.results if w["head_sha"] in path])

    def test_pair_and_both_cis_required(self):
        self.assertEqual(src.candidate(self.api, F, B)["run"], 7)
        self.ci["conclusion"] = "failure"
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B)

    def test_only_unfinished_trusted_checks_wait_without_fetching_artifacts(self):
        for row, name in zip(self.results, ("frontend-ci", "backend-ci", "pair")):
            for status in ("requested", "queued", "pending", "waiting", "in_progress"):
                with self.subTest(name=name, status=status), patch.dict(row, status=status, conclusion=None):
                    with self.assertRaisesRegex(src.WaitingForCI, name + "_pending") as caught:
                        src.candidate(self.api, F, B, number=7)
                    self.assertEqual((caught.exception.run_id, caught.exception.status), (row["id"], status))
        self.assertTrue(all(call.args[1] == "workflow_runs" for call in self.api.listing.call_args_list))

    def test_pending_check_does_not_mask_failure_or_invalid_evidence(self):
        with patch.dict(self.ci, status="queued", conclusion=None):
            for row, name in ((self.results[1], "backend-ci"), (self.pair, "pair")):
                for status, result in (("completed", "failure"), ("completed", "timed_out"),
                                       ("completed", "cancelled"), ("completed", None),
                                       ("unknown", None), ("in_progress", "success")):
                    with self.subTest(name=name, status=status, result=result), \
                            patch.dict(row, status=status, conclusion=result):
                        with self.assertRaisesRegex(src.Block, name + "_not_green"):
                            src.candidate(self.api, F, B)
            with self.assertRaisesRegex(src.Block, "pair_not_found"):
                src.candidate(self.api, F, B, number=999)
            for invalid in (dict(id=True), dict(id=0), dict(head_repository={"id": 1})):
                with self.subTest(invalid=invalid), patch.dict(self.ci, invalid):
                    with self.assertRaisesRegex(src.Block, "frontend-ci_not_green"):
                        src.candidate(self.api, F, B)
            self.results.append(self.ci.copy())
            with self.assertRaisesRegex(src.Block, "frontend-ci_not_green"):
                src.candidate(self.api, F, B)

    def test_untrusted_source_and_stale_build(self):
        for k, value in (("event", "pull_request"), ("head_branch", "other"),
                         ("head_repository", {"id": 1}), ("head_sha", F), ("status", "queued")):
            self.results[-1] = dict(self.pair, **{k: value})
            with self.assertRaises(src.Block):
                src.candidate(self.api, F, B)

    def test_run_identity_and_artifact(self):
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B, 5)
        self.artifact["expired"] = True
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B)

    def test_index_is_optional_but_is_bound_to_the_exact_push_when_present(self):
        expected = {"run": 7, "attempt": 1, "id": 20, "size": 60, "digest": "a"*64, "frontend": F, "backend": B}
        self.assertEqual(src.candidate(self.api, F, B), expected)
        index = dict(self.artifact, name="delivery-index", id=21, size_in_bytes=16*1024**2, digest="sha256:"+"9"*64)
        self.artifacts.append(index)
        expected["index"] = {"id": 21, "size": 16*1024**2, "digest": "9"*64}
        self.assertEqual(src.candidate(self.api, F, B), expected)
        self.artifacts.append(index)
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B)

    def test_invalid_index_or_lite_cannot_fall_back_to_unbound_delivery(self):
        index = dict(self.artifact, name="delivery-index", id=21)
        for base, limit in ((self.artifact, 512), (index, 16)):
            for change in ({"expired": True}, {"expired": None}, {"id": 0}, {"id": True},
                           {"id": 41.5}, {"size_in_bytes": True}, {"size_in_bytes": 0},
                           {"size_in_bytes": limit*1024**2+1}, {"digest": "a"*64}, {"digest": None},
                           {"workflow_run": {"id": 8, "head_sha": B}},
                           {"workflow_run": {"id": 7, "head_sha": F}}, {"workflow_run": None}):
                with self.subTest(name=base["name"], change=change):
                    self.artifacts = [dict(item, **change) if item is base else item for item in (self.artifact, index)]
                    with self.assertRaises(src.Block):
                        src.candidate(self.api, F, B)
        self.artifacts = [self.artifact, dict(index, id=20)]
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B)

    def test_download_host(self):
        for url in ("http://host.blob.core.windows.net/a", "https://bad.org",
                    "https://example.com/a", "https://a.blob.core.windows.net.evil.org",
                    "https://user@a.blob.core.windows.net/x", "https://a.blob.core.windows.net:85"):
            with self.assertRaises(src.Block):
                src.validate_url(url)
        src.validate_url("https://a.blob.core.windows.net/some-file")

    def test_review_requires_owner_and_production(self):
        rows = [dict(state="approved", user={"id":src.OWNER}, environments=[{"name":"production", "id":31741320922}])]
        self.assertTrue(src.approved(rows))
        rows[0]["user"]["id"] = 10
        self.assertFalse(src.approved(rows))
        rows[0]["user"]["id"] = src.OWNER
        rows[0]["environments"] = [{"name":"dev"}]
        self.assertFalse(src.approved(rows))

    def test_title_bound_to_current_pair_and_strict_mode(self):
        valid = dict(head_repository={"id":src.REPO_ID}, head_sha=F, head_branch="main", event="workflow_dispatch",
            conclusion="success", status="completed", path=".github/workflows/cloud-release.yml",
            actor={"id":src.OWNER}, triggering_actor={"id":src.OWNER}, run_attempt=1,
            display_title="V3 deploy 7 "+F+" "+B, id=77)
        self.assertEqual(src.request(valid,F,B), ("deploy",7))
        for change in ({"event":"pull_request"},{"actor":{"id":1}},{"head_sha":B},
                       {"display_title":"V3 shell 7 "+F+" "+B},{"run_attempt":2}):
            self.assertIsNone(src.request(dict(valid, **change),F,B))
        self.assertIsNone(src.request(valid,F,F))

    def test_cannot_reuse_ambiguous_or_recreated_environment_approval(self):
        row = dict(user={"id":src.OWNER}, environments=[{"name":"production", "id":31741320922}], state="approved")
        self.assertFalse(src.approved([row,dict(row,state="rejected")]))
        self.assertFalse(src.approved([row, row]))
        self.assertFalse(src.approved([dict(row,environments=[{"name":"production", "id":1}])]))

    def test_queue_bound_to_push_branch_revision_and_protected_main(self):
        row = dict(head_repository={"id":src.REPO_ID}, head_sha=F, head_branch="main", event="workflow_run",
                   conclusion="success", status="completed", path=src.CONTROL, actor={"id":5},
                   triggering_actor={"id":5}, run_attempt=1, id=77)
        for branch, sha, mode in (("main",F,"wechat"), ("backend-main",B,"deploy")):
            row.update(display_title=f"V3 queue 7 {branch} {sha}")
            self.assertEqual(src.request(row,F,B), (mode,7))
            for change in ({"head_sha":B}, {"run_attempt":2}, {"event":"workflow_dispatch"},
                           {"display_title":f"V3 queue 7 {branch} {'e'*40}"}):
                self.assertIsNone(src.request(dict(row,**change),F,B))

    def test_unified_marker_rejects_legacy_split_permissions(self):
        row = dict(id=77, head_sha=F, run_attempt=1, event="workflow_run")
        self.api.listing.side_effect = None
        jobs = [dict(name=name, status="completed", conclusion=conclusion, run_id=77, head_sha=F,
                     run_attempt=1) for name, conclusion in
                (("check", "success"), ("auto-release", "success"), ("approve", "skipped"))]
        self.api.listing.return_value = jobs
        self.assertTrue(src.queue_job(self.api, row, "deploy"))
        self.assertTrue(src.queue_job(self.api, row, "wechat"))
        for name in ("auto-deploy", "auto-wechat"):
            self.api.listing.return_value = [jobs[0], dict(jobs[1], name=name), jobs[2]]
            self.assertFalse(src.queue_job(self.api, row, "deploy"))

    def test_auto_marker_requires_exact_first_attempt_job_set(self):
        row = dict(id=77, head_sha=F, run_attempt=1, event="workflow_run")
        jobs = [dict(name=name, status="completed", conclusion=conclusion, run_id=77, head_sha=F,
                     run_attempt=1) for name, conclusion in
                (("check", "success"), ("auto-release", "success"), ("approve", "skipped"))]
        self.api.listing.side_effect = None
        self.api.listing.return_value = jobs
        self.assertTrue(src.queue_job(self.api, row, "deploy"))
        self.api.listing.assert_called_once_with("actions/runs/77/attempts/1/jobs", "jobs")
        for change in (dict(run_attempt=2), dict(event="workflow_dispatch")):
            self.assertFalse(src.queue_job(self.api, dict(row, **change), "deploy"))
        self.api.listing.return_value = [jobs[0], dict(jobs[1], conclusion="skipped"), jobs[2]]
        self.assertIsNone(src.queue_job(self.api, row, "deploy"))
        self.assertIs(src.queue_job(self.api, row, "deploy", schema_approved=True), False)
        for change in (dict(run_attempt=2), dict(run_id=23), dict(head_sha=B), dict(status="waiting"),
                       dict(conclusion="failure"), dict(name="check"), dict(name="auto-display")):
            with self.subTest(change=change):
                self.api.listing.return_value = [jobs[0], dict(jobs[1], **change), *jobs[2:]]
                self.assertIs(src.queue_job(self.api, row, "deploy"), False)
        for invalid in (jobs[:2], jobs + jobs[:1], [*jobs[:2], dict(jobs[2], conclusion="success")],
                        [dict(jobs[0], conclusion="failure"), *jobs[1:]]):
            self.api.listing.return_value = invalid
            self.assertFalse(src.queue_job(self.api, row, "deploy"))

        self.api.listing.return_value = jobs
        self.assertFalse(src.queue_job(self.api, row, "combined"))
        self.assertFalse(src.queue_job(self.api, row, "deploy", schema_approved=True))
        self.api.listing.return_value = [jobs[0], dict(jobs[1], conclusion="skipped"),
                                         dict(jobs[2], conclusion="success")]
        self.assertTrue(src.queue_job(self.api, row, "deploy", schema_approved=True))
        self.assertFalse(src.queue_job(self.api, row, "wechat", schema_approved=True))

    def test_entire_pending_history_must_be_merged_prs_on_the_correct_branch(self):
        first = dict(ref="refs/heads/backend-main", after=B, before="c"*40, activity_type="pr_merge")
        second = dict(first, after="c"*40, before=F)
        self.api.get.side_effect = None
        self.api.get.return_value = [first, second]
        self.assertTrue(src.merged_prs(self.api, "backend-main", F, B))
        self.assertFalse(src.merged_prs(self.api, "main", F, B))
        self.api.get.return_value = [dict(row, ref="refs/heads/main") for row in (first, second)]
        self.assertTrue(src.merged_prs(self.api, "main", F, B))
        self.api.get.assert_called_with("activity?ref=main&per_page=100")
        for rows in ([], [first], [dict(first, after=F)], [first, dict(second, activity_type="push")],
                     [dict(first, ref="refs/heads/main"), second], [first, dict(second, after=B)]):
            self.api.get.return_value = rows
            self.assertFalse(src.merged_prs(self.api, "backend-main", F, B))

    def test_wechat_artifact_must_belong_to_the_request_and_be_unique(self):
        item = dict(self.artifact, name="wechat-source", workflow_run={"id":77, "head_sha":F})
        self.api.listing.side_effect = None
        self.api.listing.return_value = [item]
        self.assertEqual(src.wechat_source(self.api, "request-77", F), dict(id=20, size=60, digest="a"*64))
        self.api.listing.assert_called_once_with("actions/runs/77/artifacts", "artifacts")
        for invalid in ([], [item]*2, [self.artifact], [dict(item, expired=True)], [dict(item, digest="bad")],
                        [dict(item, size_in_bytes=100*1024**2)], [dict(item, workflow_run={"id":1,"head_sha":F})],
                        [dict(item, workflow_run={"id":77,"head_sha":B})]):
            self.api.listing.return_value = invalid
            with self.assertRaises(src.Block):
                src.wechat_source(self.api, "request-77", F)

    def test_raw_blob_is_size_bounded_and_only_requested_by_full_object_id(self):
        api = src.GitHub("test")
        api.opener = Mock()
        for bad in ("main", F[:12], "../" + F, "f"*39 + "/"):
            with self.assertRaises(src.Block):
                api.blob(bad, 3)
        api.opener.open.assert_not_called()
        def response(body):
            stream = BytesIO(body)
            stream.status, stream.headers = 200, {}
            return stream
        api.opener.open.side_effect = [TimeoutError(), response(b"abc"), response(b"ab"), response(b"abcd")]
        with patch.object(src.time, "sleep"):
            self.assertEqual(api.blob(F, 3), b"abc")
        req = api.opener.open.call_args.args[0]
        self.assertEqual(req.full_url, "https://api.github.com/repos/" + src.REPO + "/git/blobs/" + F)
        self.assertEqual(req.get_header("Accept"), "application/vnd.github.raw+json")
        self.assertEqual(req.get_header("Accept-encoding"), "identity")
        self.assertEqual(api.opener.open.call_args.kwargs["timeout"], 25)
        for _ in range(2):
            with self.assertRaises(src.Block):
                api.blob(F, 3)

    def test_blob_retries_transient_network_errors_but_not_permission_failures(self):
        api = src.GitHub("test")
        api.opener = Mock()
        for error, attempts in ((src.urllib.error.URLError(TimeoutError()), 3),
                                (src.urllib.error.HTTPError("url", 503, "busy", {}, None), 3),
                                (src.urllib.error.HTTPError("url", 403, "forbidden", {}, None), 1)):
            api.opener.reset_mock()
            api.opener.open.side_effect = error
            with self.subTest(error=error), patch.object(src.time, "sleep") as sleep:
                with self.assertRaises(src.urllib.error.URLError):
                    api.blob(F, 3)
                self.assertEqual(api.opener.open.call_count, attempts)
                self.assertEqual(sleep.call_count, attempts - 1)

    def test_compare_is_cross_checked_against_two_complete_regular_file_trees(self):
        blob = dict(path="styles.css", mode="100644", type="blob", sha=F, size=1024)
        changed = dict(blob, sha=B)
        extra = dict(blob, path="payment.py")
        before = dict(truncated=False, tree=[blob, extra])
        after = dict(truncated=False, tree=[changed, extra])
        files = [dict(filename="styles.css", status="modified", sha=B)]

        def eligible(old=before, new=after, diff=files):
            self.api.get.side_effect = [old, new]
            return src.modified_blobs(self.api, F, B, diff)

        self.assertTrue(eligible())
        for invalid in (dict(after, truncated=True), dict(after, tree=[changed]),
                        dict(after, tree=[changed, extra, extra]),
                        dict(after, tree=[changed, dict(extra, sha=B)])):
            self.assertFalse(eligible(new=invalid))
        for change in (dict(mode="100755"), dict(mode="120000"), dict(type="commit"), dict(sha="bad id"),
                       dict(size=2*1024**2+1), dict(size=None)):
            self.assertFalse(eligible(new=dict(after, tree=[dict(changed, **change), extra])))
            self.assertFalse(eligible(old=dict(before, tree=[dict(blob, **change), extra])))
        for item in (dict(status="added"), dict(status="renamed"), dict(previous_filename="a"),
                     dict(sha=F), dict(filename="unknown")):
            self.assertFalse(eligible(diff=[dict(files[0], **item)]))
        self.assertFalse(eligible(diff=files*2))


class Metadata(unittest.TestCase):
    def setUp(self):
        import io
        import gzip
        self.github = src.GitHub("offline-only")
        self.github.opener = Mock()
        self.good = io.BytesIO(gzip.compress(b'{"verified":true}'))
        self.good.headers = {"Content-Encoding":"gzip"}

    def test_compressed_trees_and_request_header(self):
        self.github.opener.open.return_value = self.good
        self.assertTrue(self.github.get("git/trees/fixture")["verified"])
        req = self.github.opener.open.call_args.args[0]
        self.assertEqual(req.get_header("Accept-encoding"), "gzip")

    def test_broken_connection_retries_get_without_trusting_partial_state(self):
        from http.client import IncompleteRead
        from unittest.mock import patch
        self.github.opener.open.side_effect = [IncompleteRead(b'{"verified":true}'), self.good]
        with patch("time.sleep"):
            self.assertTrue(self.github.get("git/trees/fixture")["verified"])
        self.assertEqual(self.github.opener.open.call_count, 2)

    def test_compression_cannot_bypass_response_limit(self):
        import io
        import gzip
        large = io.BytesIO(gzip.compress(b" "*1024*1024*11))
        large.headers = self.good.headers
        self.github.opener.open.return_value = large
        with self.assertRaisesRegex(src.Block,"api_response_too_large"):
            self.github.get("git/trees/fixture")

    def test_no_retries_for_auth_or_redirect_and_bounded_timeouts(self):
        import io
        from urllib.error import HTTPError
        from unittest.mock import patch
        for code in (401,403,302):
            self.github.opener.open.reset_mock()
            self.github.opener.open.side_effect = HTTPError("offline",code,"",{},io.BytesIO())
            self.addCleanup(self.github.opener.open.side_effect.close)
            with self.assertRaises(HTTPError):
                self.github.get("branches/main")
            self.assertEqual(self.github.opener.open.call_count,1)
        self.github.opener.open.reset_mock()
        self.github.opener.open.side_effect = TimeoutError()
        with patch("time.sleep"), self.assertRaises(TimeoutError):
            self.github.get("branches/main")
        self.assertEqual(self.github.opener.open.call_count,3)


class ArtifactTransfer(unittest.TestCase):
    def setUp(self):
        import hashlib
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.out = Path(home.name)/"test.zip"
        self.data = b"abcdefghij"
        self.pkg = dict(size=len(self.data),id=25,digest=hashlib.sha256(self.data).hexdigest())
        self.github = src.GitHub("offline-only")
        self.github.opener = Mock()
        self.github.opener.open.side_effect = self.serve
        self.github.location = Mock(return_value="https://a.blob.core.windows.net/example")
        self.bad_range = False
        self.truncate = False
        size = patch.object(src,"CHUNK",4,create=True)
        size.start()
        self.addCleanup(size.stop)

    def serve(self, req, timeout):
        import io
        self.assertIsNone(req.get_header("Authorization"))
        self.assertEqual(req.full_url,self.github.location.return_value)
        start, end = map(int,req.get_header("Range").removeprefix("bytes=").split("-"))
        chunk = self.data[start:end+1]
        if self.truncate and start == 0:
            self.truncate = False
            chunk = chunk[:-1]
        response = io.BytesIO(chunk)
        response.status = 206
        response.headers = {"Content-Range":"bytes 1-1/10" if self.bad_range else f"bytes {start}-{end}/10"}
        return response

    def test_reassemble_by_offset_with_partial_last_range_and_bounded_retry(self):
        from unittest.mock import patch
        self.truncate = True
        with patch("time.sleep"):
            self.github.download(self.pkg,self.out)
        self.assertEqual(self.out.read_bytes(),self.data)
        self.assertEqual(self.github.opener.open.call_count,4)
        self.assertEqual(self.github.location.call_count,1)

    def test_only_missing_spans_are_fetched_and_retries_do_not_inflate_totals(self):
        from unittest.mock import patch
        self.truncate = True
        with self.out.open("w+b") as stream, patch("time.sleep"):
            stream.write(b"_" * len(self.data))
            stream.seek(3)
            self.assertEqual(self.github.fetch_ranges(self.pkg, stream, [(0, 2), (4, 9)]), 7)
            self.assertEqual(stream.tell(), 3)
            stream.seek(0)
            self.assertEqual(stream.read(), b"ab__efghi_")
            self.assertEqual(self.github.fetch_ranges(self.pkg, stream, []), 0)
        self.assertCountEqual([call.args[0].get_header("Range") for call in self.github.opener.open.call_args_list],
                              ["bytes=0-1", "bytes=0-1", "bytes=4-7", "bytes=8-8"])

    def test_bad_ranges_fail_before_writing_or_requesting_any_part(self):
        with self.out.open("w+b") as stream:
            with self.assertRaises(src.Block):
                self.github.fetch_ranges(self.pkg, stream, [(0, 1)])
            stream.truncate(len(self.data))
            for spans in ([(-1, 1)], [(8, 11)], [(1, 1)], [(2, 1)], [(0, 2), (1, 4)],
                          [(4, 5), (0, 2)], [(True, 2)], [(0, 2.0)], [(0,)], [None]):
                with self.subTest(spans=spans), self.assertRaises(src.Block):
                    self.github.fetch_ranges(self.pkg, stream, spans)
            self.github.location.assert_not_called()
            self.assertEqual(stream.read(), bytes(len(self.data)))

    def test_short_range_write_blocks_reconstruction(self):
        from unittest.mock import patch
        with self.out.open("w+b") as stream, patch("os.pwrite", return_value=1):
            stream.truncate(len(self.data))
            with self.assertRaisesRegex(src.Block, "short_artifact_write"):
                self.github.fetch_ranges(self.pkg, stream, [(4, 6)])

    def test_remote_cannot_substitute_range_or_digest(self):
        self.bad_range = True
        with self.assertRaisesRegex(src.Block,"unexpected_artifact_range"):
            self.github.download(self.pkg,self.out)
        self.bad_range = False
        self.pkg.update(digest="9"*64)
        with self.assertRaisesRegex(src.Block,"bad_download_digest"):
            self.github.download(self.pkg,self.out.with_name("next.zip"))

    def test_bad_signed_redirect_is_not_opened(self):
        import io
        from urllib.error import HTTPError
        self.github.open = Mock(side_effect=HTTPError("offline",302,"",{"Location":"https://example.org/file"},io.BytesIO()))
        with self.assertRaisesRegex(src.Block,"untrusted_download"):
            src.GitHub.location(self.github,25)
        self.github.opener.open.assert_not_called()
