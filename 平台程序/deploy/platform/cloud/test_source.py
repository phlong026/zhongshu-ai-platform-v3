import unittest
from unittest.mock import Mock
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
                             digest="sha256:" + "a" * 64)
        self.api = Mock()
        self.api.listing.side_effect = lambda path, field: ([self.artifact] if field=="artifacts"
                                                           else [w for w in self.results if w["head_sha"] in path])

    def test_pair_and_both_cis_required(self):
        self.assertEqual(src.candidate(self.api, F, B)["run"], 7)
        self.ci["conclusion"] = "failure"
        with self.assertRaises(src.Block):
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
