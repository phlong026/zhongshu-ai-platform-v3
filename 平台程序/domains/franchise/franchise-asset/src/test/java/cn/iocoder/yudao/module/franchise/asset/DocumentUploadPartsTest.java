package cn.iocoder.yudao.module.franchise.asset;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DocumentUploadPartsTest {
    @TempDir Path dir;

    @Test
    void fullSizeDocumentUsesBoundedPartsAndReleasesTheReservation() throws Exception {
        long limit = 300L << 20;
        var spool = new AssetSpool(dir, limit);
        var uploads = new DocumentUploadParts(spool);
        byte[] buffer = new byte[DocumentUploadParts.PART_BYTES];
        var digest = MessageDigest.getInstance("SHA-256");
        for (int i = 0; i < 75; i++) {
            buffer[0] = (byte) i;
            digest.update(buffer);
            try (var complete = uploads.append(7, limit, (long) i * buffer.length, new ByteArrayInputStream(buffer))) {
                if (i < 74) assertThat(complete).isNull();
                else assertThat(complete.file.integrity(limit)).isEqualTo(
                        new AssetUploadFile.Integrity(limit, HexFormat.of().formatHex(digest.digest())));
            }
        }
        try (var reservation = spool.reserve(limit); var paths = Files.list(dir)) {
            assertThat(paths.map(path -> path.getFileName().toString())).containsExactly(".asset-spool.lock");
        }
    }

    @Test
    void abandonedPartExpiresAndFreesQuotaWithoutAcceptingTheTailAsACompleteFile() throws Exception {
        int part = DocumentUploadParts.PART_BYTES;
        var spool = new AssetSpool(dir, part + 1);
        var uploads = new DocumentUploadParts(spool);
        uploads.append(7, part + 1, 0, new ByteArrayInputStream(new byte[part]));
        uploads.discardBefore(System.currentTimeMillis() - DocumentUploadParts.IDLE_MILLIS);
        assertThatThrownBy(() -> spool.reserve(1)).isInstanceOf(AssetSpool.CapacityBusy.class);
        uploads.discardBefore(Long.MAX_VALUE);
        assertThatThrownBy(() -> uploads.append(7, part + 1, part, new ByteArrayInputStream(new byte[1])))
                .hasMessageContaining("分块");
        try (var reservation = spool.reserve(part + 1); var paths = Files.list(dir)) {
            assertThat(paths.map(path -> path.getFileName().toString())).containsExactly(".asset-spool.lock");
        }
    }
}
