package cn.iocoder.yudao.module.franchise.asset;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import lombok.extern.slf4j.Slf4j;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;

/** A partial document stays in the private, quota-limited spool until the last part or an idle timeout. */
@Slf4j
final class DocumentUploadParts {
    static final int PART_BYTES = 4 << 20;
    static final long IDLE_MILLIS = Duration.ofMinutes(5).toMillis();
    private final ConcurrentHashMap<Long, Snapshot> active = new ConcurrentHashMap<>();
    private final AssetSpool spool;

    DocumentUploadParts(AssetSpool spool) { this.spool = spool; }

    static final class Snapshot implements AutoCloseable {
        private final AssetSpool.Reservation reservation;
        final AssetUploadFile file;
        private long next;
        private long touched = System.currentTimeMillis();

        Snapshot(AssetSpool.Reservation reservation) throws IOException {
            this.reservation = reservation;
            try { file = reservation.file(); }
            catch (IOException e) { reservation.close(); throw e; }
        }

        @Override public void close() throws IOException {
            try { file.close(); } finally { reservation.close(); }
        }
    }

    // Only the caller that detaches the complete snapshot may publish it, then it must close it.
    Snapshot append(long id, long size, long offset, InputStream input) throws IOException {
        if (size <= PART_BYTES || offset < 0 || offset >= size || offset % PART_BYTES != 0) throw invalidPart();
        int length = (int) Math.min(PART_BYTES, size - offset);
        byte[] bytes = new byte[length];
        if (input.readNBytes(bytes, 0, length) != length || input.read() != -1) throw invalidPart();
        Snapshot part = active.get(id);
        if (part == null) {
            if (offset != 0) throw invalidPart();
            var first = new Snapshot(spool.reserve(size));
            var existing = active.putIfAbsent(id, first);
            if (existing != null) first.close();
            part = existing == null ? first : existing;
        }
        synchronized (part) {
            if (active.get(id) != part || offset > part.next) throw invalidPart();
            // A lost response can replay the same position, never append the bytes twice.
            try (var channel = java.nio.channels.FileChannel.open(part.file.path, StandardOpenOption.WRITE)) {
                channel.position(offset);
                var buffer = java.nio.ByteBuffer.wrap(bytes);
                while (buffer.hasRemaining()) channel.write(buffer);
            } catch (IOException error) {
                active.remove(id, part);
                part.close();
                throw error;
            }
            part.touched = System.currentTimeMillis();
            part.next = Math.max(part.next, offset + length);
            if (part.next < size) return null;
            active.remove(id, part);
            return part;
        }
    }

    void discardBefore(long cutoff) {
        active.forEach((id, part) -> {
            synchronized (part) {
                if (part.touched > cutoff || !active.remove(id, part)) return;
                try { part.close(); }
                catch (IOException error) {
                    log.warn("B upload cleanup failed asset={} error={}", id, error.getClass().getSimpleName());
                }
            }
        });
    }

    private static ServiceException invalidPart() {
        return new ServiceException(1_071_000_001, "分块位置或长度不匹配，请重新上传");
    }
}
