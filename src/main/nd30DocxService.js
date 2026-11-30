const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const zlib = require("node:zlib");

// ==================== CRC32 & PURE-NODE ZIP WRITER (DOCX) ====================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, "/"), "utf-8");
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(String(entry.content || ""), "utf-8");
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4); // version needed
    localHdr.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHdr.writeUInt16LE(8, 8); // deflate
    localHdr.writeUInt16LE(dosTime, 10);
    localHdr.writeUInt16LE(dosDate, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(compBuf.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, compBuf);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(8, 10);
    centralHdr.writeUInt16LE(dosTime, 12);
    centralHdr.writeUInt16LE(dosDate, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(compBuf.length, 20);
    centralHdr.writeUInt32LE(rawBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

// ==================== NGHỊ ĐỊNH 30/2020/NĐ-CP CONSTANTS & SETTINGS ====================
const STANDARD_QUOC_HIEU = "CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM";
const STANDARD_TIEU_NGU = "Độc lập - Tự do - Hạnh phúc";

const DEFAULT_ND30_SETTINGS = {
  autoGenerateOnAssign: true,
  useAiDrafting: true,
  nextDocNumber: 1,
  parentAgency: "ỦY BAN NHÂN DÂN TỈNH/THÀNH PHỐ",
  issuingAgency: "ỦY BAN NHÂN DÂN XÃ/PHƯỜNG",
  agencyCode: "UBND",
  departmentCode: "VP",
  location: "Hà Nội",
  signerTitle: "CHỦ TỊCH",
  signerName: "Nguyễn Văn A",
  marginTopMm: 20,
  marginBottomMm: 20,
  marginLeftMm: 30,
  marginRightMm: 15,
  quocHieuSize: 12,
  tieuNguSize: 13,
  agencyNameSize: 12,
  docTitleSize: 14,
  bodyFontSize: 14,
  firstLineIndentCm: 1.27,
  spaceBeforePt: 6,
  spaceAfterPt: 0,
  lineSpacingMultiplier: 1.15,
};

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function readAddInSettingsFromAppData(appDataDir = process.env.APPDATA || "") {
  if (!appDataDir) return null;
  const xmlPath = path.join(appDataDir, "NghiDinh30WordAddIn", "settings.xml");
  if (!fs.existsSync(xmlPath)) return null;

  try {
    const xml = fs.readFileSync(xmlPath, "utf-8");
    const getTag = (tag) => {
      const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
      return m ? decodeXmlEntities(m[1].trim()) : undefined;
    };
    const getNum = (tag, fallback) => {
      const raw = getTag(tag);
      if (raw === undefined || raw === "") return fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fallback;
    };

    return {
      parentAgency: getTag("DefaultParentAgency") || DEFAULT_ND30_SETTINGS.parentAgency,
      issuingAgency: getTag("DefaultIssuingAgency") || DEFAULT_ND30_SETTINGS.issuingAgency,
      agencyCode: getTag("DefaultAgencyCode") || DEFAULT_ND30_SETTINGS.agencyCode,
      departmentCode: getTag("DefaultDepartmentCode") || DEFAULT_ND30_SETTINGS.departmentCode,
      location: getTag("DefaultLocation") || DEFAULT_ND30_SETTINGS.location,
      signerTitle: getTag("DefaultSignerTitle") || DEFAULT_ND30_SETTINGS.signerTitle,
      signerName: getTag("DefaultSignerName") || DEFAULT_ND30_SETTINGS.signerName,
      marginTopMm: getNum("PreferredMarginTopMm", 20),
      marginBottomMm: getNum("PreferredMarginBottomMm", 20),
      marginLeftMm: getNum("PreferredMarginLeftMm", 30),
      marginRightMm: getNum("PreferredMarginRightMm", 15),
      quocHieuSize: getNum("PreferredQuocHieuSize", 12),
      tieuNguSize: getNum("PreferredTieuNguSize", 13),
      agencyNameSize: getNum("PreferredAgencyNameSize", 12),
      docTitleSize: getNum("PreferredDocTitleSize", 14),
      bodyFontSize: getNum("PreferredBodyFontSize", 14),
      firstLineIndentCm: getNum("PreferredFirstLineIndentCm", 1.27),
      spaceBeforePt: getNum("PreferredSpaceBeforePt", 6),
      spaceAfterPt: getNum("PreferredSpaceAfterPt", 0),
      lineSpacingMultiplier: getNum("PreferredLineSpacingMultiplier", 1.15),
    };
  } catch (err) {
    console.warn("Could not read NghiDinh30WordAddIn settings.xml:", err?.message || err);
    return null;
  }
}

// ==================== UNIT CONVERSIONS & TEXT HELPERS ====================
function mmToTwips(mm) {
  return Math.round((Number(mm) || 0) * (1440 / 25.4));
}

function cmToTwips(cm) {
  return Math.round((Number(cm) || 0) * (1440 / 2.54));
}

function ptToHalfPt(pt) {
  return Math.round((Number(pt) || 14) * 2);
}

function ptToTwips(pt) {
  return Math.round((Number(pt) || 0) * 20);
}

function formatStandardLocationDate(location, date = new Date()) {
  const loc = String(location || "Hà Nội").trim() || "Hà Nội";
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const day = d.getDate();
  const month = d.getMonth() + 1;
  const dayStr = day < 10 ? `0${day}` : String(day);
  // Theo Nghị định 30/2020/NĐ-CP: ngày 1-9 và tháng 1, 2 thêm số 0 ở đầu
  const monthStr = month === 1 || month === 2 ? `0${month}` : String(month);
  return `${loc}, ngày ${dayStr} tháng ${monthStr} năm ${d.getFullYear()}`;
}

function formatDraftLocationDate(location, date = new Date()) {
  const loc = String(location || "Hà Nội").trim() || "Hà Nội";
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${loc}, ngày      tháng      năm ${d.getFullYear()}`;
}

function formatDocNumberPadded(num) {
  const raw = String(num ?? "01").trim();
  if (/^\d+$/.test(raw)) {
    const n = Number.parseInt(raw, 10);
    return n < 10 ? `0${n}` : String(n);
  }
  return raw || "01";
}

function formatDueDateVN(dueDateStr) {
  if (!dueDateStr) return "";
  const d = new Date(dueDateStr);
  if (Number.isNaN(d.getTime())) return String(dueDateStr).trim();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  if ((hh === "17" && min === "00") || (hh === "00" && min === "00")) {
    return `trước ngày ${dd}/${mm}/${yyyy}`;
  }
  return `trước ${hh}h${min} ngày ${dd}/${mm}/${yyyy}`;
}

function formatDueDateShortVN(dueDateStr) {
  if (!dueDateStr) return "";
  const d = new Date(dueDateStr);
  if (Number.isNaN(d.getTime())) return String(dueDateStr).trim();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `trước ngày ${dd}/${mm}/${yyyy}`;
}

function formatReceivedDateVN(dateStr) {
  if (!dateStr) return "";
  const m = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    return `ngày ${m[3]} tháng ${m[2]} năm ${m[1]}`;
  }
  return String(dateStr).trim();
}

function formatAboutClause(rawTitle) {
  let s = String(rawTitle || "").trim();
  if (!s) return "";
  if (/^v\/v[:.\s]*/i.test(s)) {
    s = s.replace(/^v\/v[:.\s]*/i, "").trim();
  } else if (/^về việc\s+/i.test(s)) {
    s = s.replace(/^về việc\s+/i, "").trim();
  }
  if (!s) return "";
  return `về việc ${s.charAt(0).toLowerCase()}${s.slice(1)}`;
}

function formatAdminPhraseCase(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const acronyms = new Set(["UBND", "HĐND", "VP", "TW", "TP", "BCH", "ĐU", "CNTT", "CĐS", "KHCN", "SKHCN"]);
  const lowerWords = new Set(["xã", "phường", "thị", "trấn", "huyện", "quận", "tỉnh", "thành", "phố", "và", "của"]);
  const words = s.split(/\s+/);
  return words
    .map((w, idx) => {
      const upper = w.toUpperCase();
      if (acronyms.has(upper)) return upper;
      const lower = w.toLowerCase();
      if (idx > 0 && lowerWords.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

function deriveAgencyNames(settings = {}) {
  const rawParent = String(settings.parentAgency || "").trim();
  const rawIssuing = String(settings.issuingAgency || "").trim();
  const location = String(settings.location || "").trim();

  const isOffice = /văn\s*phòng/i.test(rawIssuing);
  const combined = `${rawParent} ${rawIssuing}`;
  let levelNoun = "";
  if (/(?<!\p{L})xã(?!\p{L})/iu.test(combined)) levelNoun = "xã";
  else if (/(?<!\p{L})phường(?!\p{L})/iu.test(combined)) levelNoun = "phường";
  else if (/(?<!\p{L})thị\s*trấn(?!\p{L})/iu.test(combined)) levelNoun = "thị trấn";
  else if (/(?<!\p{L})huyện(?!\p{L})/iu.test(combined)) levelNoun = "huyện";
  else if (/(?<!\p{L})quận(?!\p{L})/iu.test(combined)) levelNoun = "quận";
  else if (/(?<!\p{L})thành\s*phố(?!\p{L})/iu.test(combined)) levelNoun = "thành phố";
  else if (/(?<!\p{L})tỉnh(?!\p{L})/iu.test(combined)) levelNoun = "tỉnh";

  // Xác định tên đầy đủ của cơ quan chỉ đạo (UBND ...)
  let ubndSource = isOffice ? rawParent : rawIssuing || rawParent;
  ubndSource = ubndSource.replace(/^UBND(?!\p{L})/iu, "Ủy ban nhân dân").replace(/^ỦY BAN NHÂN DÂN(?!\p{L})/iu, "Ủy ban nhân dân");
  let ubndFullName = formatAdminPhraseCase(ubndSource)
    .replace(/^Ủy Ban Nhân Dân/i, "Ủy ban nhân dân");
  if (/^Ủy ban nhân dân(\s+(xã|phường|tỉnh|thành phố))?$/i.test(ubndFullName) && location) {
    ubndFullName = `${ubndFullName} ${location}`.trim();
  }
  if (!ubndFullName) {
    ubndFullName = levelNoun ? `Ủy ban nhân dân ${levelNoun}` : "Ủy ban nhân dân";
  }

  const ubndMediumName = levelNoun ? `Ủy ban nhân dân ${levelNoun}` : "Ủy ban nhân dân";
  const ubndShortName = levelNoun ? `UBND ${levelNoun}` : "UBND";

  let officePhrase = ubndShortName;
  if (isOffice) {
    let formattedOffice = formatAdminPhraseCase(rawIssuing)
      .replace(/^Văn Phòng/i, "Văn phòng");
    if (levelNoun && !new RegExp(`(?<!\\p{L})${levelNoun}(?!\\p{L})`, "iu").test(formattedOffice)) {
      formattedOffice = `${formattedOffice} ${levelNoun}`;
    }
    officePhrase = formattedOffice;
  }

  return {
    isOffice,
    levelNoun,
    ubndFullName,
    ubndMediumName,
    ubndShortName,
    officePhrase,
  };
}

function detectIncomingDocType(docNumber = "", title = "") {
  const num = String(docNumber || "").trim();
  const tit = String(title || "").trim();
  if (/\/KH[-/]/i.test(num) || /^kế hoạch\b/i.test(tit)) return "Kế hoạch";
  if (/\/TB[-/]/i.test(num) || /^thông báo\b/i.test(tit)) return "Thông báo";
  if (/\/GM[-/]/i.test(num) || /^giấy mời\b/i.test(tit)) return "Giấy mời";
  if (/\/TTr[-/]/i.test(num) || /^tờ trình\b/i.test(tit)) return "Tờ trình";
  if (/\/BC[-/]/i.test(num) || /^báo cáo\b/i.test(tit)) return "Báo cáo";
  if (/\/QĐ[-/]/i.test(num) || /^quyết định\b/i.test(tit)) return "Quyết định";
  return "Công văn";
}

function lowercaseFirstForClause(text) {
  const s = String(text || "").trim();
  if (!s) return "";
  const firstWord = s.split(/\s+/)[0] || "";
  if (firstWord.length >= 2 && firstWord === firstWord.toUpperCase() && /\p{L}/u.test(firstWord)) {
    return s;
  }
  return s.charAt(0).toLowerCase() + s.slice(1);
}

const SUPERIOR_REPLY_KEYWORDS_REGEX =
  /(?:báo cáo|lấy ý kiến|góp ý|tham gia ý kiến|xin ý kiến|cung cấp(?:\s+thông tin|\s+danh sách|\s+số liệu|\s+hồ sơ)?|tổng hợp|thống kê|phúc đáp|trả lời|đăng ký|đề xuất|giới thiệu nhân sự|cử cán bộ|cử đại biểu|gửi về|báo cáo về|nộp về|trình\s+(?:ubnd|sở|ban|ngành))/iu;

function inferSuperiorReplyRequirement(doc = {}) {
  const combined = `${String(doc.title || "")} ${String(doc.notes || "")}`.trim();
  if (!combined) return false;
  return SUPERIOR_REPLY_KEYWORDS_REGEX.test(combined);
}

function hasSuperiorRecipientClause(text) {
  const s = String(text || "").trim();
  if (!s) return false;
  return /(?:gửi|báo cáo|chuyển|nộp|phản hồi|trả lời|đăng ký|trình)\s+(?:kết quả\s+|văn bản\s+|danh sách\s+|hồ sơ\s+|ý kiến\s+)?(?:về|cho|đến|tới|lên)\s+\S+/iu.test(
    s
  );
}

function stripTrailingSuperiorRecipientClause(text) {
  const s = String(text || "").trim();
  if (!s) return "";
  return s
    .replace(
      /(?:,\s*|\s+và\s+|\s+)(?:có\s+văn\s+bản\s+)?(?:gửi|báo cáo|chuyển|nộp)\s+(?:kết quả\s+|văn bản\s+)?(?:về|cho|đến|tới|lên)\s+[^.;]+$/iu,
      ""
    )
    .replace(/[;,.\s]+$/, "")
    .trim();
}

function applySuperiorReplyRule(
  shortActionClause,
  { requiresSuperiorReply = null, reportRecipientAgency = "", issuerClean = "" } = {}
) {
  const cleaned = String(shortActionClause || "").replace(/[.;]+$/, "").trim();
  if (requiresSuperiorReply === true) {
    const targetAgency = String(reportRecipientAgency || issuerClean || "").trim();
    if (targetAgency && !hasSuperiorRecipientClause(cleaned)) {
      if (!cleaned) {
        return `tổng hợp, báo cáo gửi về ${targetAgency}`;
      }
      if (
        /(?:báo cáo|góp ý|ý kiến|danh sách|số liệu|thông tin|kết quả|hồ sơ|phúc đáp|trả lời|đề xuất|đăng ký)$/iu.test(
          cleaned
        )
      ) {
        return `${cleaned} gửi về ${targetAgency}`;
      }
      return `${cleaned} và gửi về ${targetAgency}`;
    }
    return cleaned || "tổng hợp, báo cáo theo quy định";
  }

  if (requiresSuperiorReply === false) {
    const withoutSend = stripTrailingSuperiorRecipientClause(cleaned);
    return withoutSend || "tổ chức triển khai thực hiện theo quy định";
  }

  return cleaned;
}

function cleanShortActionClause(
  rawText,
  { issuerClean = "", hasDueDate = false, requiresSuperiorReply = null, title = "" } = {}
) {
  const rawLines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-•*+\d.)\s]+/, "").trim())
    .filter(Boolean);

  const cleanedLines = [];
  for (let line of rawLines) {
    line = line.replace(/[.;]+$/, "").trim();
    if (hasDueDate) {
      line = line
        .replace(
          /[,;]?\s*(?:thời hạn\s*(?:hoàn thành|báo cáo|gửi)?\s*[:\-]?\s*)?(?:hoàn thành\s*)?(?:trước|chậm nhất(?:\s+là)?|hạn(?:\s+cuối)?|đến)\s*(?:(?:\d{1,2}\s*[h:]\s*\d{0,2}\s*)?ngày\s*)?\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?$/iu,
          ""
        )
        .trim();
    }
    line = line
      .replace(/^giao\s+[^,.;]+?\s*(?:chủ trì|phối hợp)[^.]*\.\s*/iu, "")
      .replace(/^tham mưu\s+(?:UBND|Ủy ban nhân dân)(?:\s+(?:xã|phường|thị trấn|huyện|quận|tỉnh|thành phố))?\s*/iu, "")
      .replace(/[.;,]+$/, "")
      .trim();

    if (!line) continue;
    // Bỏ qua dòng chỉ nhắc chung việc "nghiên cứu nội dung công văn" vì câu trước đã nêu sẵn
    if (/^nghiên cứu(?:\s+(?:nội dung|hồ sơ|dự thảo|văn bản|công văn))?(?:\s+nêu trên)?$/iu.test(line)) {
      continue;
    }
    cleanedLines.push(lowercaseFirstForClause(line));
  }

  let chosen = "";
  if (cleanedLines.length === 1) {
    chosen = cleanedLines[0];
  } else if (cleanedLines.length > 1) {
    const actionRegex = /(tham mưu|góp ý|ý kiến|báo cáo|gửi|tổng hợp|triển khai|tổ chức|rà soát|xử lý|thực hiện|phối hợp)/iu;
    const prioritized = cleanedLines.filter((l) => actionRegex.test(l));
    const pool = prioritized.length > 0 ? prioritized : cleanedLines;
    // Chọn tối đa 2 ý ngắn gọn nhất để giữ đúng bố cục súc tích của mẫu công văn
    const selected = [];
    let totalLen = 0;
    for (const item of pool) {
      if (selected.length >= 2 || (selected.length >= 1 && totalLen + item.length > 140)) break;
      selected.push(item);
      totalLen += item.length;
    }
    chosen = selected.join("; ");
  }

  if (!chosen) {
    const needsReply =
      typeof requiresSuperiorReply === "boolean"
        ? requiresSuperiorReply
        : inferSuperiorReplyRequirement({ title });
    if (needsReply && issuerClean) {
      if (/(?:lấy ý kiến|góp ý|tham gia ý kiến|xin ý kiến)/iu.test(String(title || ""))) {
        chosen = `có ý kiến góp ý và gửi về ${issuerClean}`;
      } else if (/(?:báo cáo|tổng hợp|thống kê)/iu.test(String(title || ""))) {
        chosen = `tổng hợp, báo cáo gửi về ${issuerClean}`;
      } else {
        chosen = `tổ chức triển khai thực hiện và có văn bản gửi về ${issuerClean}`;
      }
    } else {
      chosen = "tổ chức triển khai thực hiện theo quy định";
    }
  }
  return lowercaseFirstForClause(chosen).replace(/[.;]+$/, "").trim();
}

function buildTemplateBodyParagraphs({
  doc = {},
  agencyNames = {},
  targetUnit = "",
  primaryUnit = "",
  coordNames = [],
  incomingDocType = "Công văn",
  aboutClause = "",
  shortActionClause = "",
}) {
  const { isOffice, ubndFullName, ubndMediumName, ubndShortName, officePhrase } = agencyNames;
  const docNumberClean = String(doc.docNumber || "").trim();
  const issuerClean = String(doc.issuer || "").trim();
  const receivedPhrase = doc.receivedDate ? formatReceivedDateVN(doc.receivedDate) : "";
  const dueShort = formatDueDateShortVN(doc.dueDate);
  const docNoun = String(incomingDocType || "Công văn").trim() || "Công văn";

  const bodyParagraphs = [];

  if (docNumberClean || issuerClean) {
    const docRef = [
      docNumberClean ? `${docNoun} số ${docNumberClean}` : docNoun,
      receivedPhrase,
      issuerClean ? `của ${issuerClean}` : "",
      aboutClause,
    ]
      .filter(Boolean)
      .join(" ");
    bodyParagraphs.push(`${ubndFullName} nhận được ${docRef}.`);
    bodyParagraphs.push(`Về vấn đề này, ${ubndMediumName} có ý kiến như sau:`);
  } else {
    bodyParagraphs.push(
      `Về nhiệm vụ${aboutClause ? ` ${aboutClause}` : ""}, ${ubndMediumName} có ý kiến chỉ đạo như sau:`
    );
  }

  const leadAssignLine =
    `Giao ${targetUnit} chủ trì, phối hợp với các cơ quan, đơn vị có liên quan nghiên cứu nội dung ` +
    `${docNumberClean || issuerClean ? `${docNoun} nêu trên` : "công việc được giao"}.`;
  const coordinatorNote =
    !primaryUnit && coordNames.length > 0 ? ` (Phối hợp thực hiện: ${coordNames.join(", ")})` : "";
  const dueSuffix = dueShort ? ` **${dueShort}.**` : ".";
  bodyParagraphs.push(
    `${leadAssignLine} Tham mưu ${ubndShortName} ${shortActionClause}${coordinatorNote}${dueSuffix}`
  );

  const closingLine = isOffice
    ? `${officePhrase} thông báo ý kiến chỉ đạo của ${ubndShortName} đến ${targetUnit} biết, phối hợp triển khai thực hiện./.`
    : `${ubndShortName} thông báo đến ${targetUnit} biết, phối hợp triển khai thực hiện./.`;
  bodyParagraphs.push(ensureClosingPunctuation(closingLine));

  return { bodyParagraphs, closingLine };
}

function normalizeCongVanSubject(rawSubject) {
  let s = String(rawSubject || "").trim();
  if (!s) {
    return "V/v phân công triển khai thực hiện nhiệm vụ chuyên môn";
  }
  if (/^v\/v\b/i.test(s)) {
    return "V/v " + s.replace(/^v\/v[:.\s]*/i, "").trim();
  }
  if (/^về việc\s+/i.test(s)) {
    return "V/v " + s.replace(/^về việc\s+/i, "").trim();
  }
  return "V/v " + s.charAt(0).toLowerCase() + s.slice(1);
}

function ensureClosingPunctuation(text) {
  const s = String(text || "").trim();
  if (!s) return "";
  if (s.endsWith("./.")) return s;
  return s.replace(/[.;/]+$/, "") + "./.";
}

function buildDeterministicAssignmentPlan(doc = {}, cfg = DEFAULT_ND30_SETTINGS) {
  const settings = { ...DEFAULT_ND30_SETTINGS, ...(cfg || {}) };
  const agencyCode = String(settings.agencyCode || "UBND").trim() || "UBND";
  const deptCode = String(settings.departmentCode || "VP").trim() || "VP";
  const agencyNames = deriveAgencyNames(settings);
  const { isOffice, ubndShortName } = agencyNames;

  const assignees = Array.isArray(doc.assignees) ? doc.assignees : [];
  const leadNames = assignees
    .filter((a) => a?.role !== "coord")
    .map((a) => a.displayName || a.userId)
    .filter(Boolean);
  const coordNames = assignees
    .filter((a) => a?.role === "coord")
    .map((a) => a.displayName || a.userId)
    .filter(Boolean);

  const primaryUnit = String(doc.department || "").trim();
  const recipients = [];
  if (primaryUnit) recipients.push(primaryUnit);
  for (const name of [...leadNames, ...coordNames]) {
    const label = primaryUnit ? `${name} (${primaryUnit})` : name;
    if (!recipients.includes(name) && !recipients.includes(label)) {
      if (!primaryUnit) recipients.push(name);
    }
  }
  if (recipients.length === 0) {
    recipients.push("Các phòng, ban chuyên môn và đơn vị liên quan");
  }

  const targetUnit =
    primaryUnit ||
    (leadNames.length > 0 ? leadNames.join(", ") : "các phòng, ban chuyên môn có liên quan");

  const docNumberClean = String(doc.docNumber || "").trim();
  const issuerClean = String(doc.issuer || "").trim();
  const aboutClause = formatAboutClause(doc.title);
  const incomingDocType = detectIncomingDocType(docNumberClean, doc.title);
  const dueShort = formatDueDateShortVN(doc.dueDate);

  const rawNoteLines = String(doc.notes || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-•*+\d.)\s]+/, "").trim())
    .filter(Boolean);
  const shortActionClause = cleanShortActionClause(doc.notes, {
    issuerClean,
    hasDueDate: Boolean(dueShort),
    title: doc.title,
  });

  const { bodyParagraphs, closingLine } = buildTemplateBodyParagraphs({
    doc,
    agencyNames,
    targetUnit,
    primaryUnit,
    coordNames,
    incomingDocType,
    aboutClause,
    shortActionClause,
  });

  const noiNhan = isOffice
    ? ["Như trên;", `${ubndShortName};`, "Lãnh đạo VP;", "Lưu: VT."]
    : ["Như trên;", `Lãnh đạo ${ubndShortName};`, `Lưu: VT, ${deptCode}.`];

  const assigneeLabelParts = [];
  if (leadNames.length > 0) assigneeLabelParts.push(`Chủ trì: ${leadNames.join(", ")}`);
  if (coordNames.length > 0) assigneeLabelParts.push(`Phối hợp: ${coordNames.join(", ")}`);

  return {
    documentNumber: formatDocNumberPadded(settings.nextDocNumber || 1),
    symbolSuffix: `${agencyCode}-${deptCode}`,
    subject: normalizeCongVanSubject(doc.title),
    recipients,
    bodyParagraphs,
    preambleParagraphs: bodyParagraphs.slice(0, 2),
    departmentAssignments: [
      {
        departmentName: targetUnit,
        role: assigneeLabelParts.join("; ") || "Chủ trì tham mưu, thực hiện",
        tasks: rawNoteLines.length > 0 ? rawNoteLines : [`Tham mưu ${ubndShortName} ${shortActionClause}`],
        deadline: formatDueDateVN(doc.dueDate),
      },
    ],
    closingParagraph: closingLine,
    noiNhan,
    _meta: {
      agencyNames,
      targetUnit,
      primaryUnit,
      coordNames,
      incomingDocType,
      aboutClause,
      shortActionClause,
    },
  };
}

// ==================== OOXML BUILDER (NGHỊ ĐỊNH 30/2020/NĐ-CP) ====================
function buildMarkdownBoldRuns(text, { fontSizePt = 14, italic = false } = {}) {
  const segments = String(text || "").split(/(\*\*[^*]+\*\*)/g);
  const runs = [];
  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) {
      runs.push(buildRunXml(seg.slice(2, -2), { fontSizePt, bold: true, italic }));
    } else {
      runs.push(buildRunXml(seg, { fontSizePt, bold: false, italic }));
    }
  }
  return runs.length > 0 ? runs : [buildRunXml("", { fontSizePt, bold: false, italic })];
}

function buildRunXml(text, { fontSizePt = 14, bold = false, italic = false } = {}) {
  const sz = ptToHalfPt(fontSizePt);
  return (
    `<w:r>` +
    `<w:rPr>` +
    `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>` +
    (bold ? `<w:b/><w:bCs/>` : "") +
    (italic ? `<w:i/><w:iCs/>` : "") +
    `<w:color w:val="auto"/>` +
    `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>` +
    `</w:rPr>` +
    `<w:t xml:space="preserve">${escapeXml(text)}</w:t>` +
    `</w:r>`
  );
}

function buildParagraphXml({
  runs = [],
  alignment = "left",
  firstLineIndentTwips = 0,
  leftIndentTwips = 0,
  spaceBeforeTwips = 0,
  spaceAfterTwips = 0,
  lineMultiplier = 1.15,
  singleSpacing = false,
  extraInnerXml = "",
} = {}) {
  const jc =
    alignment === "justify"
      ? "both"
      : alignment === "center"
      ? "center"
      : alignment === "right"
      ? "right"
      : "left";
  const lineVal = singleSpacing ? 240 : Math.round((lineMultiplier || 1.15) * 240);

  let indAttrs = "";
  if (leftIndentTwips > 0) indAttrs += ` w:left="${leftIndentTwips}"`;
  if (firstLineIndentTwips > 0) indAttrs += ` w:firstLine="${firstLineIndentTwips}"`;

  return (
    `<w:p>` +
    `<w:pPr>` +
    `<w:spacing w:before="${spaceBeforeTwips}" w:after="${spaceAfterTwips}" w:line="${lineVal}" w:lineRule="auto"/>` +
    (indAttrs ? `<w:ind${indAttrs}/>` : "") +
    `<w:jc w:val="${jc}"/>` +
    `</w:pPr>` +
    extraInnerXml +
    runs.join("") +
    `</w:p>`
  );
}

function buildVmlHorizontalLineRun({ widthPt, leftOffsetPt, topOffsetPt, altTag }) {
  const w = Math.max(20, Number(widthPt) || 60).toFixed(1);
  const left = Math.max(0, Number(leftOffsetPt) || 0).toFixed(1);
  const top = Math.max(8, Number(topOffsetPt) || 15).toFixed(1);
  return (
    `<w:r><w:pict>` +
    `<v:line id="${escapeXml(altTag || "ND30_LINE")}" alt="${escapeXml(altTag || "")}" ` +
    `style="position:absolute;left:0;text-align:left;margin-left:${left}pt;margin-top:${top}pt;width:${w}pt;height:0;z-index:251658240" ` +
    `from="0,0" to="${w}pt,0" strokeweight="0.75pt" strokecolor="#000000"/>` +
    `</w:pict></w:r>`
  );
}

function buildCongVanDocxBuffer(plan, cfg = DEFAULT_ND30_SETTINGS) {
  const settings = { ...DEFAULT_ND30_SETTINGS, ...(cfg || {}) };

  const pageW = mmToTwips(210);
  const pageH = mmToTwips(297);
  const mTop = mmToTwips(settings.marginTopMm);
  const mBottom = mmToTwips(settings.marginBottomMm);
  const mLeft = mmToTwips(settings.marginLeftMm);
  const mRight = mmToTwips(settings.marginRightMm);

  const usableTwips = pageW - mLeft - mRight; // ~9354 twips
  const col1W = Math.round(usableTwips * 0.44); // 44%
  const col2W = usableTwips - col1W; // 56%

  const col1Pt = col1W / 20;
  const col2Pt = col2W / 20;

  const parentAgency = String(settings.parentAgency || "").trim().toUpperCase();
  const issuingAgency = String(settings.issuingAgency || "").trim().toUpperCase();

  // Độ dài đường kẻ ngang dưới tên cơ quan ban hành (~42% độ dài dòng chữ, cân giữa ô cột 1)
  const estAgencyTextPt = Math.min(col1Pt - 16, Math.max(48, issuingAgency.length * settings.agencyNameSize * 0.52));
  const agencyLineWidthPt = Math.max(36, estAgencyTextPt * 0.42);
  const agencyLineLeftPt = (col1Pt - agencyLineWidthPt) / 2;

  // Độ dài đường kẻ ngang dưới Tiêu ngữ "Độc lập - Tự do - Hạnh phúc" (100% độ dài dòng chữ, ~159.5pt ở cỡ 13)
  const tieuNguLineWidthPt = settings.tieuNguSize >= 13.5 ? 171 : 159.5;
  const tieuNguLineLeftPt = (col2Pt - tieuNguLineWidthPt) / 2;

  const noBorderXml =
    `<w:tblBorders>` +
    `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>` +
    `</w:tblBorders>`;

  // 1. Header Table (2x2)
  const headerTableXml =
    `<w:tbl>` +
    `<w:tblPr>` +
    `<w:tblW w:w="${usableTwips}" w:type="dxa"/>` +
    `<w:jc w:val="center"/>` +
    noBorderXml +
    `<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="60" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${col1W}"/><w:gridCol w:w="${col2W}"/></w:tblGrid>` +
    // Row 1
    `<w:tr>` +
    `<w:tc><w:tcPr><w:tcW w:w="${col1W}" w:type="dxa"/></w:tcPr>` +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      runs: [buildRunXml(parentAgency, { fontSizePt: settings.agencyNameSize, bold: false })],
    }) +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceAfterTwips: ptToTwips(6),
      extraInnerXml: buildVmlHorizontalLineRun({
        widthPt: agencyLineWidthPt,
        leftOffsetPt: agencyLineLeftPt,
        topOffsetPt: settings.agencyNameSize + 3,
        altTag: "ND30_LINE_AGENCY",
      }),
      runs: [buildRunXml(issuingAgency, { fontSizePt: settings.agencyNameSize, bold: true })],
    }) +
    `</w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="${col2W}" w:type="dxa"/></w:tcPr>` +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      runs: [buildRunXml(STANDARD_QUOC_HIEU, { fontSizePt: settings.quocHieuSize, bold: true })],
    }) +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceAfterTwips: ptToTwips(6),
      extraInnerXml: buildVmlHorizontalLineRun({
        widthPt: tieuNguLineWidthPt,
        leftOffsetPt: tieuNguLineLeftPt,
        topOffsetPt: settings.tieuNguSize + 3,
        altTag: "ND30_LINE_TIEUNGU",
      }),
      runs: [buildRunXml(STANDARD_TIEU_NGU, { fontSizePt: settings.tieuNguSize, bold: true })],
    }) +
    `</w:tc>` +
    `</w:tr>` +
    // Row 2
    `<w:tr>` +
    `<w:tc><w:tcPr><w:tcW w:w="${col1W}" w:type="dxa"/></w:tcPr>` +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceBeforeTwips: ptToTwips(2),
      spaceAfterTwips: ptToTwips(2),
      runs: [
        buildRunXml(
          `Số:        /${String(
            plan.symbolSuffix || `${settings.agencyCode}-${settings.departmentCode}`
          ).trim()}`,
          { fontSizePt: 13, bold: false }
        ),
      ],
    }) +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceBeforeTwips: ptToTwips(2),
      spaceAfterTwips: ptToTwips(2),
      runs: [buildRunXml(normalizeCongVanSubject(plan.subject), { fontSizePt: 12, bold: false })],
    }) +
    `</w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="${col2W}" w:type="dxa"/></w:tcPr>` +
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceBeforeTwips: ptToTwips(2),
      spaceAfterTwips: ptToTwips(2),
      runs: [
        buildRunXml(formatDraftLocationDate(settings.location, new Date()), {
          fontSizePt: 13,
          bold: false,
          italic: true,
        }),
      ],
    }) +
    `</w:tc>` +
    `</w:tr>` +
    `</w:tbl>`;

  // 2. Kính gửi block (Phụ lục I Mục II.9.a: chữ đứng 14pt, KHÔNG in đậm)
  const bodyBlocks = [];
  const recipients = Array.isArray(plan.recipients) ? plan.recipients.filter(Boolean) : [];
  if (recipients.length === 1) {
    bodyBlocks.push(
      buildParagraphXml({
        alignment: "center",
        spaceBeforeTwips: ptToTwips(6),
        spaceAfterTwips: ptToTwips(6),
        lineMultiplier: settings.lineSpacingMultiplier,
        runs: [
          buildRunXml(
            `Kính gửi: ${String(recipients[0]).trim().replace(/[.;]+$/, "")}`,
            { fontSizePt: settings.bodyFontSize, bold: false }
          ),
        ],
      })
    );
  } else if (recipients.length > 1) {
    bodyBlocks.push(
      buildParagraphXml({
        alignment: "left",
        leftIndentTwips: cmToTwips(3.5),
        spaceBeforeTwips: ptToTwips(6),
        spaceAfterTwips: ptToTwips(2),
        lineMultiplier: settings.lineSpacingMultiplier,
        runs: [buildRunXml("Kính gửi:", { fontSizePt: settings.bodyFontSize, bold: false })],
      })
    );
    recipients.forEach((rec, idx) => {
      const isLast = idx === recipients.length - 1;
      const clean = String(rec).trim().replace(/^-\s*/, "").replace(/[.;]+$/, "");
      bodyBlocks.push(
        buildParagraphXml({
          alignment: "left",
          leftIndentTwips: cmToTwips(5.15),
          spaceBeforeTwips: ptToTwips(1),
          spaceAfterTwips: ptToTwips(isLast ? 6 : 1),
          lineMultiplier: settings.lineSpacingMultiplier,
          runs: [
            buildRunXml(`- ${clean}${isLast ? "." : ";"}`, {
              fontSizePt: settings.bodyFontSize,
              bold: false,
            }),
          ],
        })
      );
    });
  }

  const indentTwips = cmToTwips(settings.firstLineIndentCm);
  const spaceBefore = ptToTwips(settings.spaceBeforePt);
  const spaceAfter = ptToTwips(settings.spaceAfterPt);

  const bodyParas = Array.isArray(plan.bodyParagraphs)
    ? plan.bodyParagraphs.map((p) => String(p || "").trim()).filter(Boolean)
    : [];

  if (bodyParas.length > 0) {
    bodyParas.forEach((paraText, idx) => {
      const isLast = idx === bodyParas.length - 1;
      const finalTxt = isLast ? ensureClosingPunctuation(paraText) : paraText;
      bodyBlocks.push(
        buildParagraphXml({
          alignment: "justify",
          firstLineIndentTwips: indentTwips,
          spaceBeforeTwips: spaceBefore,
          spaceAfterTwips: spaceAfter,
          lineMultiplier: settings.lineSpacingMultiplier,
          runs: buildMarkdownBoldRuns(finalTxt, { fontSizePt: settings.bodyFontSize }),
        })
      );
    });
  } else {
    // 3. Preamble (Legacy fallback)
    for (const pre of plan.preambleParagraphs || []) {
      if (!String(pre || "").trim()) continue;
      bodyBlocks.push(
        buildParagraphXml({
          alignment: "justify",
          firstLineIndentTwips: indentTwips,
          spaceBeforeTwips: spaceBefore,
          spaceAfterTwips: spaceAfter,
          lineMultiplier: settings.lineSpacingMultiplier,
          runs: [buildRunXml(String(pre).trim(), { fontSizePt: settings.bodyFontSize })],
        })
      );
    }

    // 4. Department Assignments (Legacy fallback)
    const assignments = Array.isArray(plan.departmentAssignments)
      ? plan.departmentAssignments
      : [];
    assignments.forEach((item, idx) => {
      if (!item || !String(item.departmentName || "").trim()) return;
      const roleSuffix = item.role ? ` (${String(item.role).trim()})` : "";
      const deptHeader = `${idx + 1}. Giao ${String(item.departmentName).trim()}${roleSuffix}:`;
      bodyBlocks.push(
        buildParagraphXml({
          alignment: "justify",
          firstLineIndentTwips: indentTwips,
          spaceBeforeTwips: spaceBefore,
          spaceAfterTwips: spaceAfter,
          lineMultiplier: settings.lineSpacingMultiplier,
          runs: [
            buildRunXml(deptHeader, {
              fontSizePt: settings.bodyFontSize,
              bold: true,
            }),
          ],
        })
      );

      for (const t of item.tasks || []) {
        const cleanTask = String(t || "")
          .trim()
          .replace(/^[-+•*]+\s*/, "");
        if (!cleanTask) continue;
        const ended = /[.;]$/.test(cleanTask) ? cleanTask : `${cleanTask}.`;
        bodyBlocks.push(
          buildParagraphXml({
            alignment: "justify",
            firstLineIndentTwips: indentTwips,
            spaceBeforeTwips: spaceBefore,
            spaceAfterTwips: spaceAfter,
            lineMultiplier: settings.lineSpacingMultiplier,
            runs: [buildRunXml(`- ${ended}`, { fontSizePt: settings.bodyFontSize })],
          })
        );
      }

      if (item.deadline && String(item.deadline).trim()) {
        const dl = String(item.deadline).trim().replace(/[.;]+$/, "");
        bodyBlocks.push(
          buildParagraphXml({
            alignment: "justify",
            firstLineIndentTwips: indentTwips,
            spaceBeforeTwips: spaceBefore,
            spaceAfterTwips: spaceAfter,
            lineMultiplier: settings.lineSpacingMultiplier,
            runs: [
              buildRunXml(`- Thời hạn hoàn thành/báo cáo: ${dl}.`, {
                fontSizePt: settings.bodyFontSize,
                italic: true,
              }),
            ],
          })
        );
      }
    });

    // 5. Closing Paragraph (bắt buộc kết thúc bằng ./.)
    if (plan.closingParagraph) {
      bodyBlocks.push(
        buildParagraphXml({
          alignment: "justify",
          firstLineIndentTwips: indentTwips,
          spaceBeforeTwips: spaceBefore,
          spaceAfterTwips: spaceAfter,
          lineMultiplier: settings.lineSpacingMultiplier,
          runs: [
            buildRunXml(ensureClosingPunctuation(plan.closingParagraph), {
              fontSizePt: settings.bodyFontSize,
            }),
          ],
        })
      );
    }
  }

  // 6. Signature Table (50% / 50%)
  const sigColW = Math.floor(usableTwips / 2);
  const sigCol2W = usableTwips - sigColW;
  const noiNhanList =
    Array.isArray(plan.noiNhan) && plan.noiNhan.length > 0
      ? plan.noiNhan
      : ["Như trên;", `Lãnh đạo ${settings.issuingAgency};`, `Lưu: VT, ${settings.departmentCode}.`];

  const noiNhanParas = [
    buildParagraphXml({
      alignment: "left",
      singleSpacing: true,
      spaceBeforeTwips: ptToTwips(1),
      spaceAfterTwips: ptToTwips(1),
      runs: [buildRunXml("Nơi nhận:", { fontSizePt: 12, bold: true, italic: true })],
    }),
    ...noiNhanList
      .map((raw) => String(raw || "").trim())
      .filter(Boolean)
      .map((raw, i, arr) => {
        const clean = raw.replace(/^-\s*/, "").replace(/[.;]+$/, "");
        const suffix = i === arr.length - 1 ? "." : ";";
        return buildParagraphXml({
          alignment: "left",
          singleSpacing: true,
          spaceBeforeTwips: ptToTwips(1),
          spaceAfterTwips: ptToTwips(1),
          runs: [buildRunXml(`- ${clean}${suffix}`, { fontSizePt: 11 })],
        });
      }),
  ].join("");

  const signerTitle = String(settings.signerTitle || "CHỦ TỊCH").trim().toUpperCase();
  const signerName = String(settings.signerName || "").trim();
  const sigRightParas = [
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceBeforeTwips: ptToTwips(1),
      spaceAfterTwips: ptToTwips(1),
      runs: [buildRunXml(signerTitle, { fontSizePt: settings.bodyFontSize, bold: true })],
    }),
    buildParagraphXml({ alignment: "center", singleSpacing: true, runs: [] }),
    buildParagraphXml({ alignment: "center", singleSpacing: true, runs: [] }),
    buildParagraphXml({ alignment: "center", singleSpacing: true, runs: [] }),
    buildParagraphXml({
      alignment: "center",
      singleSpacing: true,
      spaceBeforeTwips: ptToTwips(1),
      spaceAfterTwips: ptToTwips(1),
      runs: [buildRunXml(signerName, { fontSizePt: settings.bodyFontSize, bold: true })],
    }),
  ].join("");

  const sigTableXml =
    `<w:tbl>` +
    `<w:tblPr><w:tblW w:w="${usableTwips}" w:type="dxa"/>${noBorderXml}</w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="${sigColW}"/><w:gridCol w:w="${sigCol2W}"/></w:tblGrid>` +
    `<w:tr>` +
    `<w:tc><w:tcPr><w:tcW w:w="${sigColW}" w:type="dxa"/></w:tcPr>${noiNhanParas}</w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="${sigCol2W}" w:type="dxa"/></w:tcPr>${sigRightParas}</w:tc>` +
    `</w:tr>` +
    `</w:tbl>`;

  const emptySpacerPara = buildParagraphXml({ singleSpacing: true, runs: [] });

  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:v="urn:schemas-microsoft-com:vml" ` +
    `xmlns:o="urn:schemas-microsoft-com:office:office">` +
    `<w:body>` +
    headerTableXml +
    emptySpacerPara +
    bodyBlocks.join("") +
    emptySpacerPara +
    sigTableXml +
    `<w:sectPr>` +
    `<w:headerReference w:type="first" r:id="rIdHeaderFirst"/>` +
    `<w:headerReference w:type="default" r:id="rIdHeaderDefault"/>` +
    `<w:pgSz w:w="${pageW}" w:h="${pageH}"/>` +
    `<w:pgMar w:top="${mTop}" w:right="${mRight}" w:bottom="${mBottom}" w:left="${mLeft}" w:header="567" w:footer="567" w:gutter="0"/>` +
    `<w:titlePg/>` +
    `</w:sectPr>` +
    `</w:body>` +
    `</w:document>`;

  // Header trang 1: trống (Mục I.5 Phụ lục I NĐ 30/2020: không hiển thị số trang ở trang 1)
  const headerFirstXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:hdr>`;

  // Header từ trang 2 trở đi: đánh số trang ở giữa lề trên, cỡ 13 Times New Roman, không có chữ "Trang"
  const headerDefaultXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
    `<w:fldSimple w:instr=" PAGE ">` +
    buildRunXml("1", { fontSizePt: 13, bold: false, italic: false }) +
    `</w:fldSimple>` +
    `</w:p></w:hdr>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>` +
    `<w:sz w:val="${ptToHalfPt(settings.bodyFontSize)}"/><w:szCs w:val="${ptToHalfPt(settings.bodyFontSize)}"/>` +
    `</w:rPr></w:rPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    `</w:styles>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
    `<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;

  const docRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdHeaderFirst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>` +
    `<Relationship Id="rIdHeaderDefault" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>` +
    `</Relationships>`;

  return buildZipBuffer([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "word/_rels/document.xml.rels", content: docRelsXml },
    { name: "word/styles.xml", content: stylesXml },
    { name: "word/header1.xml", content: headerFirstXml },
    { name: "word/header2.xml", content: headerDefaultXml },
    { name: "word/document.xml", content: documentXml },
  ]);
}

// ==================== SERVICE CLASS ====================
class Nd30DocxService {
  constructor(geminiService, callGeminiRestApiFn) {
    this.geminiService = geminiService;
    this.callGeminiRestApi = callGeminiRestApiFn;
  }

  getSettings() {
    const pub = this.geminiService?.getPublicSettings?.() || {};
    return {
      ...DEFAULT_ND30_SETTINGS,
      ...(pub.nd30Settings || {}),
    };
  }

  async buildSuperiorAttachmentParts(doc, provider = "gemini") {
    const attachments = Array.isArray(doc?.attachments) ? doc.attachments : [];
    const superiorAtts = attachments.filter((att) => {
      if (!att || !att.path || att.generatedByNd30 || att.isCompletionFile) return false;
      if (att.category === "assignment" || att.category === "completed") return false;
      return true;
    });

    const parts = [];
    const attachedFileNames = [];
    const normalizedProvider = String(provider || "gemini").trim().toLowerCase();
    const supportsBinaryMedia = ["gemini", "claude", "openai", "gateway"].includes(
      normalizedProvider
    );
    const mimeMap = {
      pdf: "application/pdf",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
    };

    let extractDocxFn = null;
    const getExtractDocxFn = () => {
      if (extractDocxFn !== null) return extractDocxFn;
      try {
        const mod = require("./geminiService");
        extractDocxFn =
          typeof mod?.extractTextFromDocxBuffer === "function"
            ? mod.extractTextFromDocxBuffer
            : false;
      } catch (_) {
        extractDocxFn = false;
      }
      return extractDocxFn;
    };

    for (const att of superiorAtts.slice(0, 2)) {
      try {
        if (!fs.existsSync(att.path)) continue;
        const stat = await fsp.stat(att.path);
        if (!stat.isFile() || stat.size === 0 || stat.size > 20 * 1024 * 1024) continue;

        const fileName = att.name || path.basename(att.path);
        const ext = path.extname(att.path).replace(".", "").toLowerCase();
        const fileBuf = await fsp.readFile(att.path);

        if (mimeMap[ext]) {
          if (!supportsBinaryMedia) continue;
          parts.push({
            inlineData: {
              mimeType: mimeMap[ext],
              data: fileBuf.toString("base64"),
            },
          });
          attachedFileNames.push(fileName);
        } else if (ext === "docx") {
          const fn = getExtractDocxFn();
          const extractedText = fn ? String(fn(fileBuf) || "").trim() : "";
          if (extractedText) {
            parts.push({
              text: `[Nội dung tệp văn bản cấp trên: ${fileName}]\n${extractedText.slice(0, 15000)}`,
            });
            attachedFileNames.push(fileName);
          }
        } else if (["txt", "md", "csv", "json", "xml", "html"].includes(ext)) {
          const rawText = fileBuf.toString("utf-8").trim();
          if (rawText) {
            parts.push({
              text: `[Nội dung tệp văn bản cấp trên: ${fileName}]\n${rawText.slice(0, 15000)}`,
            });
            attachedFileNames.push(fileName);
          }
        }
      } catch (_) {
        // Bỏ qua tệp lỗi để không làm gián đoạn quá trình tạo Công văn NĐ30
      }
    }

    return { parts, attachedFileNames };
  }

  async draftPlanWithAi(doc, settings) {
    const activeAi = this.geminiService?.getActiveAiConfig?.() || {};
    const apiKey = String(activeAi.apiKey || process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey || typeof this.geminiService?.callActiveAiForJson !== "function") {
      if (!apiKey || typeof this.callGeminiRestApi !== "function") {
        return null;
      }
    }

    const pub = this.geminiService?.getPublicSettings?.() || {};
    const model = String(activeAi.model || pub.geminiModel || "gemini-2.5-flash").trim();
    const fallback = buildDeterministicAssignmentPlan(doc, settings);
    const meta = fallback._meta || {};
    const agencyNames = meta.agencyNames || deriveAgencyNames(settings);
    const { ubndFullName, ubndMediumName, ubndShortName, officePhrase, isOffice } = agencyNames;
    const dueShort = formatDueDateShortVN(doc.dueDate);
    const targetUnit = meta.targetUnit || doc.department || "Phòng chuyên môn";
    const assignees = Array.isArray(doc.assignees)
      ? doc.assignees.map((a) => `${a.displayName || a.userId} (${a.role === "coord" ? "Phối hợp" : "Chủ trì"})`).join(", ")
      : "";

    const { parts: attachmentParts, attachedFileNames } =
      await this.buildSuperiorAttachmentParts(doc, activeAi.provider || "gemini");

    const prompt = `Bạn là trợ lý văn thư hành chính Việt Nam theo Nghị định 30/2020/NĐ-CP.
Hệ thống ĐÃ CỐ ĐỊNH sẵn khung mẫu Công văn giao việc dưới đây; bạn CHỈ cần đọc kỹ nội dung văn bản cấp trên đính kèm (nếu có) và thông tin đầu vào để điền các phần biến đổi (phần [THAY]) sao cho THẬT NGẮN GỌN, CHÍNH XÁC, SÚC TÍCH:

--- KHUNG MẪU CỐ ĐỊNH ---
- Trích yếu: [THAY: subject dạng "V/v ..."]
- Kính gửi: [THAY: recipients]
- Đoạn 1: ${ubndFullName} nhận được [THAY: incomingDocType] số ${doc.docNumber || "..."} ${doc.receivedDate ? formatReceivedDateVN(doc.receivedDate) : "..."} của ${doc.issuer || "..."} [THAY: aboutClause dạng "về việc ..."].
- Đoạn 2: Về vấn đề này, ${ubndMediumName} có ý kiến như sau:
- Đoạn 3: Giao ${targetUnit} chủ trì, phối hợp với các cơ quan, đơn vị có liên quan nghiên cứu nội dung [incomingDocType] nêu trên. Tham mưu ${ubndShortName} [THAY: shortActionClause]${dueShort ? ` **${dueShort}.**` : "."}
- Đoạn 4: ${isOffice ? `${officePhrase} thông báo ý kiến chỉ đạo của ${ubndShortName} đến ${targetUnit} biết, phối hợp triển khai thực hiện./.` : `${ubndShortName} thông báo đến ${targetUnit} biết, phối hợp triển khai thực hiện./.`}
---------------------------

Thông tin văn bản đầu vào:
- Số/Ký hiệu văn bản đến: ${doc.docNumber || "(Không có)"}
- Cơ quan ban hành: ${doc.issuer || "(Không rõ)"}
- Ngày văn bản đến: ${doc.receivedDate ? formatReceivedDateVN(doc.receivedDate) : "(Không rõ)"}
- Trích yếu gốc: ${doc.title || ""}
- Đơn vị phụ trách: ${doc.department || "(Chưa chọn)"}
- Cá nhân thực hiện: ${assignees || "(Chưa chọn)"}
- Hạn hoàn thành: ${dueShort || "(Không nêu cụ thể)"}${
      doc.notes ? `\n- Ghi chú / yêu cầu chi tiết: ${doc.notes}` : ""
    }${
      attachedFileNames.length > 0
        ? `\n- Tệp văn bản cấp trên đính kèm (đã gửi kèm để đọc trực tiếp): ${attachedFileNames.join(", ")}`
        : ""
    }

⚠️ QUY TẮC BẮT BUỘC:
1. "subject": Giữ sát trích yếu gốc dạng "V/v ..." (ngắn gọn, rõ ràng).
2. "incomingDocType": Loại văn bản đến (thường là "Công văn", hoặc "Kế hoạch", "Thông báo", "Giấy mời", "Báo cáo", "Tờ trình", "Quyết định").
3. "aboutClause": Bắt đầu bằng "về việc ..." (chữ thường sau "về việc"), khớp nội dung với "subject".
4. "recipients": Mảng gồm đúng tên đơn vị nhận (mặc định: ${JSON.stringify(fallback.recipients)}).
5. "requiresSuperiorReply" (boolean — RẤT QUAN TRỌNG):
   - Đọc kỹ toàn bộ nội dung văn bản cấp trên đính kèm (đặc biệt phần đề nghị UBND xã/phường, nơi nhận báo cáo, địa chỉ gửi kết quả).
   - Trả về true nếu văn bản cấp trên YÊU CẦU UBND xã/phường phải gửi báo cáo, có ý kiến góp ý, phúc đáp, cung cấp danh sách/số liệu hoặc gửi kết quả bằng văn bản về một cơ quan cấp trên.
   - Trả về false nếu văn bản cấp trên CHỈ yêu cầu tổ chức triển khai thực hiện, tuyên truyền, phổ biến, đôn đốc hoặc thực hiện nội bộ tại địa phương mà KHÔNG yêu cầu gửi báo cáo/văn bản phản hồi về cơ quan cấp trên nào.
6. "reportRecipientAgency" (string):
   - Nếu "requiresSuperiorReply" là true: Ghi CHÍNH XÁC tên cơ quan cấp trên nhận báo cáo/văn bản phản hồi như nêu trong văn bản (ví dụ: "Sở Khoa học và Công nghệ", "Sở Nội vụ", "UBND tỉnh (qua Sở Tài chính)" — lưu ý cơ quan nhận báo cáo có thể khác với cơ quan ban hành). Nếu văn bản yêu cầu báo cáo lại nhưng không nêu cơ quan khác thì ghi theo cơ quan ban hành.
   - Nếu "requiresSuperiorReply" là false: Bắt buộc trả về chuỗi rỗng "".
7. "shortActionClause": CHỈ 1 cụm hành động thật NGẮN GỌN (6 - 22 từ) để nối ngay sau "Tham mưu ${ubndShortName} ":
   - Nếu "requiresSuperiorReply" là true: BẮT BUỘC ghi rõ hành động và nơi gửi đúng theo "reportRecipientAgency" (ví dụ: "có ý kiến góp ý và gửi về Sở Nội vụ" hoặc "tổng hợp, báo cáo kết quả thực hiện gửi về Sở Khoa học và Công nghệ").
   - Nếu "requiresSuperiorReply" là false: TUYỆT ĐỐI KHÔNG tự thêm "gửi về ..." hay "báo cáo về ..."; chỉ nêu hành động triển khai tại địa phương (ví dụ: "tổ chức triển khai thực hiện theo quy định" hoặc "tổ chức tuyên truyền, triển khai thực hiện trên địa bàn xã").
   - KHÔNG lặp lại "Tham mưu UBND...", KHÔNG lặp lại "Giao...", KHÔNG lặp lại "nghiên cứu nội dung Công văn nêu trên", KHÔNG ghi ngày tháng hạn chót (hệ thống tự gắn "${dueShort || ""}"), KHÔNG viết nhiều câu hay gạch đầu dòng.

Trả về duy nhất 1 JSON hợp lệ:
{
  "subject": "V/v ...",
  "incomingDocType": "Công văn",
  "aboutClause": "về việc ...",
  "recipients": ${JSON.stringify(fallback.recipients)},
  "requiresSuperiorReply": true,
  "reportRecipientAgency": "",
  "shortActionClause": "..."
}`;

    const requestParts = [...attachmentParts, { text: prompt }];
    const callAiOnce = async (partsPayload) => {
      if (typeof this.geminiService?.callActiveAiForJson === "function") {
        return await this.geminiService.callActiveAiForJson({
          parts: partsPayload,
          temperature: 0.1,
        });
      }
      const res = await this.callGeminiRestApi(apiKey, model, {
        contents: [{ role: "user", parts: partsPayload }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      });
      return res?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    };

    try {
      let text = "";
      try {
        text = await callAiOnce(requestParts);
      } catch (attErr) {
        if (attachmentParts.length > 0) {
          console.warn(
            "AI ND30 drafting with attachment failed, retrying metadata-only:",
            attErr?.message || attErr
          );
          text = await callAiOnce([{ text: prompt }]);
        } else {
          throw attErr;
        }
      }
      if (!text) return null;
      const cleaned = text.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
      const parsed = JSON.parse(cleaned);
      if (!parsed || typeof parsed !== "object") return null;

      const recipients =
        Array.isArray(parsed.recipients) && parsed.recipients.length > 0
          ? parsed.recipients.map((r) => String(r || "").trim()).filter(Boolean)
          : fallback.recipients;
      const finalRecipients = recipients.length > 0 ? recipients : fallback.recipients;
      const finalTargetUnit =
        String(doc.department || "").trim() || finalRecipients[0] || meta.targetUnit;
      const incomingDocType = String(parsed.incomingDocType || meta.incomingDocType || "Công văn").trim();
      const aboutClause = parsed.aboutClause
        ? formatAboutClause(parsed.aboutClause)
        : meta.aboutClause;

      const requiresSuperiorReply =
        typeof parsed.requiresSuperiorReply === "boolean"
          ? parsed.requiresSuperiorReply
          : null;
      const reportRecipientAgency = String(parsed.reportRecipientAgency || "").trim();
      const issuerClean = String(doc.issuer || "").trim();

      const cleanedClause = parsed.shortActionClause
        ? cleanShortActionClause(parsed.shortActionClause, {
            issuerClean,
            hasDueDate: Boolean(dueShort),
            requiresSuperiorReply,
            title: doc.title,
          })
        : meta.shortActionClause;

      const shortActionClause = applySuperiorReplyRule(cleanedClause, {
        requiresSuperiorReply,
        reportRecipientAgency,
        issuerClean,
      });

      const { bodyParagraphs, closingLine } = buildTemplateBodyParagraphs({
        doc,
        agencyNames,
        targetUnit: finalTargetUnit,
        primaryUnit: meta.primaryUnit || "",
        coordNames: meta.coordNames || [],
        incomingDocType,
        aboutClause,
        shortActionClause,
      });

      return {
        documentNumber: fallback.documentNumber,
        symbolSuffix: fallback.symbolSuffix,
        subject: normalizeCongVanSubject(parsed.subject || fallback.subject),
        recipients: finalRecipients,
        bodyParagraphs,
        preambleParagraphs: bodyParagraphs.slice(0, 2),
        departmentAssignments: fallback.departmentAssignments,
        closingParagraph: ensureClosingPunctuation(closingLine),
        noiNhan: fallback.noiNhan,
      };
    } catch (err) {
      console.warn("AI ND30 drafting fallback to template:", err?.message || err);
      return null;
    }
  }

  async generateAssignmentDocx(doc, { targetDir, useAi = true, incrementCounter = true } = {}) {
    if (!doc) throw new Error("Thiếu thông tin công việc để tạo Công văn giao việc.");
    const settings = this.getSettings();

    let plan = null;
    if (useAi && settings.useAiDrafting !== false) {
      plan = await this.draftPlanWithAi(doc, settings);
    }
    if (!plan) {
      plan = buildDeterministicAssignmentPlan(doc, settings);
    }

    const buf = buildCongVanDocxBuffer(plan, settings);
    await fsp.mkdir(targetDir, { recursive: true });

    const safeDocNum = String(doc.docNumber || doc.id || "GiaoViec")
      .trim()
      .replace(/[<>:"/\\|?*\x00-\x1F\s]+/g, "_")
      .slice(0, 45);
    const fileName = `CongVan_GiaoViec_${safeDocNum}_${formatDocNumberPadded(
      plan.documentNumber
    )}.docx`;
    const filePath = path.join(targetDir, fileName);
    await fsp.writeFile(filePath, buf);

    if (incrementCounter && this.geminiService?.saveSettings) {
      const nextNum = (Number.parseInt(settings.nextDocNumber, 10) || 1) + 1;
      this.geminiService.saveSettings({
        nd30Settings: {
          ...settings,
          nextDocNumber: nextNum,
        },
      });
    }

    return {
      attachment: {
        id: `att_nd30_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: fileName,
        path: filePath,
        size: buf.byteLength,
        ext: "docx",
        category: "assignment",
        isCompletionFile: false,
        generatedByNd30: true,
      },
      plan,
      filePath,
    };
  }
}

module.exports = {
  Nd30DocxService,
  DEFAULT_ND30_SETTINGS,
  readAddInSettingsFromAppData,
  buildDeterministicAssignmentPlan,
  buildCongVanDocxBuffer,
  formatStandardLocationDate,
  formatDraftLocationDate,
  normalizeCongVanSubject,
  ensureClosingPunctuation,
  cleanShortActionClause,
  inferSuperiorReplyRequirement,
  applySuperiorReplyRule,
};
