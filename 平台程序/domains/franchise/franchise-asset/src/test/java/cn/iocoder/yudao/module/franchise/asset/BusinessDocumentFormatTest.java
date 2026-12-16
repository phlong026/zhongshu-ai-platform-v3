package cn.iocoder.yudao.module.franchise.asset;

import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.apache.poi.poifs.filesystem.POIFSFileSystem;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.assertj.core.api.Assertions.assertThat;

class BusinessDocumentFormatTest {
    private static final String DOC = "application/msword";
    private static final String XLS = "application/vnd.ms-excel";
    private static final String DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private static final String XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    @TempDir Path dir;

    private String scan(String mime, byte[] body) throws IOException {
        Path file = Files.write(dir.resolve("upload.tmp"), body);
        return new AssetContentScanner().scan(mime, file, null, 0);
    }

    @Test
    void acceptsRealOoxmlPackagesOnlyWhenTheMainPartMatches() throws Exception {
        try (var doc = new XWPFDocument(); var out = new ByteArrayOutputStream()) {
            doc.createParagraph().createRun().setText("现场测量");
            doc.write(out);
            assertThat(scan(DOCX, out.toByteArray())).isNull();
            assertThat(scan(XLSX, out.toByteArray())).isNotNull();
        }
        try (var xls = new XSSFWorkbook(); var out = new ByteArrayOutputStream()) {
            xls.createSheet("尺寸").createRow(0).createCell(0).setCellValue(18);
            xls.write(out);
            assertThat(scan(XLSX, out.toByteArray())).isNull();
            assertThat(scan(DOCX, out.toByteArray())).isNotNull();
        }
    }

    @Test
    void rejectsZipImpostorsUnsafeManifestAndExcessiveMetadata() throws Exception {
        String override = "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                + "<Override PartName=\"/word/document.xml\" ContentType=\"" + DOCX + ".main+xml\"/></Types>";
        String main = "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>";
        assertThat(scan(DOCX, zip(override, "<workbook/>"))).isNotNull();
        assertThat(scan(DOCX, zip("<Types/>", main))).isNotNull();
        assertThat(scan(DOCX, zip("<!DOCTYPE Types [<!ENTITY fake 'foo'>]>" + override, main))).isNotNull();
        assertThat(scan(DOCX, zip(override + " ".repeat(1024 * 1024), main))).isNotNull();
        assertThat(scan(DOCX, new byte[]{'P', 'K', 3, 4})).isNotNull();
    }

    private byte[] zip(String types, String main) throws IOException {
        var out = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(out)) {
            zip.putNextEntry(new ZipEntry("[Content_Types].xml"));
            zip.write(types.getBytes(StandardCharsets.UTF_8));
            zip.putNextEntry(new ZipEntry("word/document.xml"));
            zip.write(main.getBytes(StandardCharsets.UTF_8));
        }
        return out.toByteArray();
    }

    @Test
    void distinguishesLegacyOfficeStreamsAndTheirHeaders() throws Exception {
        try (var book = new HSSFWorkbook(); var out = new ByteArrayOutputStream()) {
            book.createSheet("尺寸");
            book.write(out);
            assertThat(scan(XLS, out.toByteArray())).isNull();
            assertThat(scan(DOC, out.toByteArray())).isNotNull();
        }
        var word = new byte[4096];
        word[0] = (byte) 0xec;
        word[1] = (byte) 0xa5;
        word[2] = (byte) 0xc1;
        assertThat(scan(DOC, ole(word))).isNull();
        assertThat(scan(XLS, ole(word))).isNotNull();
        assertThat(scan(DOC, ole(new byte[4096]))).isNotNull();
        assertThat(scan(DOC, new byte[]{(byte) 0xd0, (byte) 0xcf, 0x11, (byte) 0xe0})).isNotNull();
    }

    private byte[] ole(byte[] data) throws IOException {
        try (var fs = new POIFSFileSystem(); var out = new ByteArrayOutputStream()) {
            fs.createDocument(new ByteArrayInputStream(data), "WordDocument");
            fs.createDocument(new ByteArrayInputStream(new byte[128]), "0Table");
            fs.writeFilesystem(out);
            return out.toByteArray();
        }
    }

    @Test
    void validatesDwgVersionAndDxfStructureIncludingBinaryAndText() throws Exception {
        byte[] dwg = new byte[512];
        System.arraycopy("AC1032".getBytes(StandardCharsets.US_ASCII), 0, dwg, 0, 6);
        dwg[11] = 1;
        dwg[17] = 33;
        assertThat(scan("image/vnd.dwg", dwg)).isNull();
        dwg[5] = '9';
        assertThat(scan("image/vnd.dwg", dwg)).isNotNull();
        assertThat(scan("image/vnd.dwg", "AC1032some text".getBytes(StandardCharsets.US_ASCII))).isNotNull();
        String text = "\ufeff999\nCreated by CAD\n0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n";
        assertThat(scan("image/vnd.dxf", text.getBytes(StandardCharsets.UTF_8))).isNull();
        assertThat(scan("image/vnd.dxf", text.substring(0, text.length() - 4).getBytes(StandardCharsets.UTF_8))).isNotNull();
        String binary = "AutoCAD Binary DXF\r\n\032\0\0\0SECTION\0\2\0ENTITIES\0\0\0ENDSEC\0\0\0EOF\0";
        assertThat(scan("image/vnd.dxf", binary.getBytes(StandardCharsets.US_ASCII))).isNull();
        assertThat(scan("image/vnd.dxf", "AutoCAD Binary DXF".getBytes(StandardCharsets.US_ASCII))).isNotNull();
        assertThat(scan("image/vnd.dxf", "SECTION\nENDSEC\nEOF".getBytes(StandardCharsets.US_ASCII))).isNotNull();
    }
}
