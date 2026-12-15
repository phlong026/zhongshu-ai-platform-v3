package cn.iocoder.yudao.module.franchise.asset;

import org.apache.poi.poifs.filesystem.POIFSFileSystem;

import javax.xml.XMLConstants;
import javax.xml.stream.XMLInputFactory;
import javax.xml.stream.XMLStreamConstants;
import javax.xml.stream.XMLStreamException;
import javax.xml.stream.XMLStreamReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Locale;
import java.util.zip.ZipFile;

/** Inspects Office container metadata and main stream signatures without materializing a workbook or document. */
final class OfficeDocumentCheck {
    private static final int MAX_MANIFEST = 1 << 20;
    private static final int MAX_PARTS = 10_000;
    private static final String CONTENT_TYPES = "[Content_Types].xml";

    private OfficeDocumentCheck() {}

    static boolean legacy(Path file, BusinessDocumentFormat format) {
        // File-backed, read-only POIFS keeps the potentially large document payload on disk.
        try (var fs = new POIFSFileSystem(file.toFile(), true)) {
            var root = fs.getRoot();
            boolean word = root.hasEntry("WordDocument");
            boolean excel = root.hasEntry("Workbook") || root.hasEntry("Book");
            if (word == excel || word != (format == BusinessDocumentFormat.DOC)) return false;
            String stream = word ? "WordDocument" : root.hasEntry("Workbook") ? "Workbook" : "Book";
            try (var input = fs.createDocumentInputStream(stream)) {
                byte[] header = input.readNBytes(32);
                if (header.length < 32) return false;
                var fields = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
                if (word) {
                    // MS-DOC FibBase points to 0Table or 1Table via the fWhichTblStm flag.
                    return fields.getShort(0) == (short) 0xa5ec && root.hasEntry((header[11] & 2) == 0 ? "0Table" : "1Table");
                }
                // MS-XLS BIFF5/8 BOF record of the workbook globals substream.
                int version = fields.getShort(4);
                return fields.getShort(0) == 0x0809 && (version == 0x0500 || version == 0x0600) && fields.getShort(6) == 5;
            }
        } catch (IOException | RuntimeException malformed) {
            // POIFS reports corrupt container and block-chain data via both checked and unchecked exceptions.
            return false;
        }
    }

    static boolean openXml(Path file, BusinessDocumentFormat format, byte[] prefix) throws IOException {
        if (prefix.length < 4 || prefix[0] != 'P' || prefix[1] != 'K' || prefix[2] != 3 || prefix[3] != 4
                || !boundedDirectory(file)) return false;
        boolean word = format == BusinessDocumentFormat.DOCX;
        String part = word ? "word/document.xml" : "xl/workbook.xml";
        try (var zip = new ZipFile(file.toFile())) {
            if (zip.size() > MAX_PARTS || zip.getEntry(CONTENT_TYPES) == null || zip.getEntry(part) == null
                    || zip.getEntry(word ? "xl/workbook.xml" : "word/document.xml") != null) return false;
            var names = new HashSet<String>();
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                String name = entries.nextElement().getName().toLowerCase(Locale.ROOT);
                if (!names.add(name) || name.contains("vbaproject") || name.contains("macrosheet")) return false;
            }
            var factory = XMLInputFactory.newDefaultFactory();
            factory.setProperty(XMLInputFactory.SUPPORT_DTD, false);
            factory.setProperty(XMLInputFactory.IS_SUPPORTING_EXTERNAL_ENTITIES, false);
            factory.setProperty(XMLConstants.ACCESS_EXTERNAL_DTD, "");
            try (var manifest = zip.getInputStream(zip.getEntry(CONTENT_TYPES));
                 var main = zip.getInputStream(zip.getEntry(part))) {
                byte[] types = manifest.readNBytes(MAX_MANIFEST + 1);
                if (types.length > MAX_MANIFEST || !declaresMainPart(factory, types, part, format.mime)) return false;
                // Never expand the whole XML part. Only the root element is needed to distinguish Word from Excel.
                var reader = factory.createXMLStreamReader(new ByteArrayInputStream(main.readNBytes(64 * 1024)));
                try {
                    if (reader.nextTag() != XMLStreamConstants.START_ELEMENT
                            || !reader.getLocalName().equals(word ? "document" : "workbook")) return false;
                    String family = word ? "wordprocessingml" : "spreadsheetml";
                    String ns = reader.getNamespaceURI();
                    return ("http://schemas.openxmlformats.org/" + family + "/2006/main").equals(ns)
                            || ("http://purl.oclc.org/ooxml/" + family + "/main").equals(ns);
                } finally {
                    reader.close();
                }
            }
        } catch (java.util.zip.ZipException | java.io.EOFException | XMLStreamException | IllegalArgumentException malformed) {
            return false;
        }
    }

    private static boolean declaresMainPart(XMLInputFactory factory, byte[] xml, String part, String mime) throws XMLStreamException {
        XMLStreamReader reader = factory.createXMLStreamReader(new ByteArrayInputStream(xml));
        try {
            if (reader.nextTag() != XMLStreamConstants.START_ELEMENT || !"Types".equals(reader.getLocalName())
                    || !"http://schemas.openxmlformats.org/package/2006/content-types".equals(reader.getNamespaceURI())) return false;
            boolean declared = false;
            while (reader.hasNext()) {
                if (reader.next() != XMLStreamConstants.START_ELEMENT) continue;
                if ("Override".equals(reader.getLocalName()) && ("/" + part).equals(reader.getAttributeValue(null, "PartName"))) {
                    if (declared || !(mime + ".main+xml").equals(reader.getAttributeValue(null, "ContentType"))) return false;
                    declared = true;
                }
            }
            return declared;
        } finally {
            reader.close();
        }
    }

    // ZipFile loads its central directory on open. Bound it first, including the 65,535-byte optional ZIP comment.
    private static boolean boundedDirectory(Path file) throws IOException {
        try (var input = new RandomAccessFile(file.toFile(), "r")) {
            byte[] tail = new byte[(int) Math.min(input.length(), 22 + 65535)];
            input.seek(input.length() - tail.length);
            input.readFully(tail);
            var buffer = ByteBuffer.wrap(tail).order(ByteOrder.LITTLE_ENDIAN);
            for (int i = tail.length - 22; i >= 0; i--) {
                if (buffer.getInt(i) != 0x06054b50 || i + 22 + Short.toUnsignedInt(buffer.getShort(i + 20)) != tail.length) continue;
                return Short.toUnsignedInt(buffer.getShort(i + 10)) <= MAX_PARTS
                        && Integer.toUnsignedLong(buffer.getInt(i + 12)) <= 8L << 20
                        && (i < 20 || buffer.getInt(i - 20) != 0x07064b50);
            }
            return false;
        }
    }
}
