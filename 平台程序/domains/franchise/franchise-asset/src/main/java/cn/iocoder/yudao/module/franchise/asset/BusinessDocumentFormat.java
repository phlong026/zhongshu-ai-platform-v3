package cn.iocoder.yudao.module.franchise.asset;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Set;

/** Extra original formats available only through BUSINESS_DOCUMENT. */
enum BusinessDocumentFormat {
    DWG(".dwg", "image/vnd.dwg"),
    DXF(".dxf", "image/vnd.dxf"),
    DOC(".doc", "application/msword"),
    XLS(".xls", "application/vnd.ms-excel"),
    DOCX(".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    XLSX(".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    private static final Set<String> DWG_VERSIONS = Set.of("AC1002", "AC1003", "AC1004", "AC1006", "AC1009",
            "AC1012", "AC1014", "AC1015", "AC1018", "AC1021", "AC1024", "AC1027", "AC1032");
    private static final Set<String> DXF_SECTIONS = Set.of("HEADER", "CLASSES", "TABLES", "BLOCKS",
            "ENTITIES", "OBJECTS", "THUMBNAILIMAGE", "ACDSDATA");
    private static final String BINARY_DXF = "AutoCAD Binary DXF\r\n\032\0";
    final String extension;
    final String mime;

    BusinessDocumentFormat(String extension, String mime) {
        this.extension = extension;
        this.mime = mime;
    }

    static BusinessDocumentFormat forMime(String mime) {
        for (var format : values()) if (format.mime.equals(mime)) return format;
        return null;
    }

    boolean matches(Path file, byte[] prefix) throws IOException {
        return switch (this) {
            case DWG -> isDwg(prefix);
            case DXF -> isDxf(file);
            case DOC, XLS -> OfficeDocumentCheck.legacy(file, this);
            case DOCX, XLSX -> OfficeDocumentCheck.openXml(file, this, prefix);
        };
    }

    private static boolean isDwg(byte[] prefix) {
        if (prefix.length < 64 || !DWG_VERSIONS.contains(new String(prefix, 0, 6, StandardCharsets.US_ASCII))) return false;
        // The version code is followed by five reserved zero bytes, then binary header fields.
        for (int i = 6; i < 11; i++) if (prefix[i] != 0) return false;
        for (int i = 11; i < 32; i++) if (prefix[i] != 0) return true;
        return false;
    }

    private static boolean isDxf(Path file) throws IOException {
        // Look at the first section and the closing group codes without loading the drawing's entities.
        try (var input = new RandomAccessFile(file.toFile(), "r")) {
            byte[] buffer = new byte[(int) Math.min(input.length(), 8192)];
            input.readFully(buffer);
            String head = new String(buffer, StandardCharsets.UTF_8);
            input.seek(input.length() - buffer.length);
            input.readFully(buffer);
            String tail = new String(buffer, StandardCharsets.UTF_8);
            if (head.startsWith(BINARY_DXF)) {
                // R13 and later use two-byte group codes. Earlier binary DXF uses one.
                String zero = head.startsWith(BINARY_DXF + "\0\0") ? "\0\0" : "\0";
                String two = zero.length() == 2 ? "\2\0" : "\2";
                String start = BINARY_DXF + zero + "SECTION\0" + two;
                return DXF_SECTIONS.stream().anyMatch(section -> head.startsWith(start + section + "\0"))
                        && tail.endsWith(zero + "ENDSEC\0" + zero + "EOF\0");
            }
            var lines = (head.startsWith("\ufeff") ? head.substring(1) : head).strip().lines().map(String::strip).toList();
            int i = 0;
            while (i < lines.size() && "999".equals(lines.get(i))) i += 2;
            if (i + 3 >= lines.size() || !"0".equals(lines.get(i)) || !"SECTION".equals(lines.get(i + 1))
                    || !"2".equals(lines.get(i + 2)) || !DXF_SECTIONS.contains(lines.get(i + 3))) return false;
            var end = tail.strip().lines().map(String::strip).toList();
            int count = end.size();
            return count >= 4 && end.subList(count - 4, count).equals(java.util.List.of("0", "ENDSEC", "0", "EOF"));
        }
    }
}
