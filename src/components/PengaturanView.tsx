import { FormEvent, useCallback, useEffect, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  CloudUpload,
  Code2,
  Copy,
  Database,
  ExternalLink,
  FolderPlus,
  Info,
  Link2,
  Mail,
  RefreshCw,
  Save,
  Settings,
  Settings2,
  Table2,
} from 'lucide-react';
import { apiRequest, formatDisplayDate } from '../lib/api';
import {
  getGoogleAccessToken,
  googleSignIn,
  googleSignOut,
  initGoogleAuth,
} from '../lib/googleAuth';
import {
  createMissingSheets,
  fetchSpreadsheetMetadata,
  pushAllSheetsData,
  readExternalReferralSheet,
  readSheetRows,
  SIPOSE_SHEET_SCHEMAS,
  type SpreadsheetMetadata,
} from '../lib/googleSheets';
import {
  hasDirectGasConfig,
  isLikelyStaticHost,
  setConfiguredGasUrl,
} from '../lib/staticGasBackend';
import type { AppSettings, ConnectedDatabase, UserPublic } from '../types/sipose';
import { Modal } from './Modal';
import { PageBanner } from './PageBanner';

interface PengaturanViewProps {
  token: string;
  user: UserPublic;
  settings: AppSettings | null;
  connectedDatabases: ConnectedDatabase[];
  onRefresh: () => Promise<void>;
  onSyncedToSheets?: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

type PengaturanTab = 'koneksi' | 'umum' | 'skema';

type ConfirmModalState =
  | { type: 'create-sheets' }
  | { type: 'push-sheets' }
  | { type: 'pull-sheets' }
  | { type: 'pull-usulan-guru' }
  | { type: 'gas-pull' }
  | { type: 'gas-push' }
  | null;

interface TidbStatusInfo {
  configured: boolean;
  connected: boolean;
  mode: 'tidb' | 'local-json';
  database: string;
  hostMasked: string;
  lastSyncAt: string;
  lastError: string;
  missingEnv: string[];
  tableCounts: {
    settings: number;
    connected_databases: number;
    users: number;
    rapbs: number;
    usulan: number;
    pengajuan: number;
    approval_logs: number;
    audit_logs: number;
  };
  excludedModules: string[];
}

const GAS_BRIDGE_SNIPPET = `/**
 * SIPOSE Central Database Bridge (Google Apps Script Web App)
 * Pasang di: DatabaseSipose -> Ekstensi -> Apps Script
 * Deploy: New deployment -> Web app -> Execute as: Me -> Who has access: Anyone
 * (Opsional) Tambahkan Script Property "SIPOSE_GAS_SECRET" untuk pengamanan token tambahan.
 */
function verifyGasSecret_(providedSecret) {
  var expected = PropertiesService.getScriptProperties().getProperty('SIPOSE_GAS_SECRET');
  if (!expected) return true;
  return String(providedSecret || '') === String(expected);
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function formatGasCell_(val, tz) {
  if (val instanceof Date) {
    var hasTime = val.getHours() !== 0 || val.getMinutes() !== 0 || val.getSeconds() !== 0;
    return Utilities.formatDate(val, tz || 'Asia/Jakarta', hasTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd');
  }
  return val;
}

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  if (!verifyGasSecret_(params.secret)) {
    return jsonOut_({ success: false, message: 'Unauthorized GAS secret.' });
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = ss.getSpreadsheetTimeZone() || 'Asia/Jakarta';
  if (params.sheet) {
    var singleSheet = ss.getSheetByName(params.sheet);
    if (!singleSheet) {
      return jsonOut_({ success: false, message: 'Sheet tidak ditemukan: ' + params.sheet });
    }
    var singleValues = singleSheet.getDataRange().getValues();
    var headers = singleValues.length > 0 ? singleValues[0].map(function(h) { return String(h).trim(); }) : [];
    var rows = singleValues.length > 1 ? singleValues.slice(1).map(function(row) {
      var obj = {};
      headers.forEach(function(key, idx) { if (key) obj[key] = formatGasCell_(row[idx], tz); });
      return obj;
    }) : [];
    return jsonOut_({ success: true, sheet: params.sheet, rows: rows });
  }

  var targetSheets = [
    'SETTING_APP', 'MASTER_USER', 'MASTER_RAPBS',
    'USULAN_PROGRAM', 'PENGAJUAN', 'PENGAJUAN_DOKUMEN', 'APPROVAL_LOG', 'USULAN_GURU'
  ];
  var data = {};
  targetSheets.forEach(function(name) {
    var sh = ss.getSheetByName(name);
    if (sh) {
      var vals = sh.getDataRange().getValues();
      data[name] = vals.length > 1
        ? vals.slice(1).map(function(r) { return r.map(function(c) { return formatGasCell_(c, tz); }); })
        : [];
    }
  });
  return jsonOut_({ success: true, spreadsheetTitle: ss.getName(), sheets: data });
}

function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRupiahGas_(n) {
  var num = Math.round(Number(n) || 0);
  return 'Rp ' + num.toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, '.');
}

function stripQuotedReply_(text) {
  var lines = String(text || '').replace(/\\r\\n/g, '\\n').split('\\n');
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (/^>/.test(line)) continue;
    if (/^(On .+ wrote:|Pada .+ menulis:|-----Original Message-----)/i.test(line.trim())) break;
    out.push(line);
  }
  return out.join('\\n').trim();
}

function extractDriveIdGas_(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  var m = s.match(/\\/(?:file|document|spreadsheets|presentation)\\/d\\/([a-zA-Z0-9_-]{15,120})/) ||
          s.match(/[?&]id=([a-zA-Z0-9_-]{15,120})/);
  if (m && m[1]) return m[1];
  return /^[a-zA-Z0-9_-]{18,120}$/.test(s) ? s : '';
}

function handleSendYayasanEmail_(p) {
  var to = String(p.to || '').trim();
  if (!to) return jsonOut_({ success: false, message: 'Alamat email tujuan Yayasan kosong.' });

  var subject = String(p.subject || ('[' + (p.nomor_pengajuan || '') + '] Pengajuan Anggaran: ' + (p.nama_program || ''))).trim();
  var attachments = [];
  var copiedFiles = [];
  var failedDriveFiles = [];

  var attachedFileNames = [];
  var seenDriveIds = {};

  function pushDriveFileAsAttachment_(fileId, fallbackName) {
    if (!fileId || seenDriveIds[fileId]) return;
    seenDriveIds[fileId] = true;
    try {
      var orig = DriveApp.getFileById(fileId);
      var origName = String(fallbackName || orig.getName() || 'lampiran').trim();
      var mime = orig.getMimeType();
      var blob;
      if (mime === MimeType.GOOGLE_DOCS || mime === MimeType.GOOGLE_SHEETS || mime === MimeType.GOOGLE_SLIDES) {
        blob = orig.getAs(MimeType.PDF);
        origName = origName.replace(/\\.pdf$/i, '') + '.pdf';
        blob.setName(origName);
      } else {
        blob = orig.getBlob();
        blob.setName(origName);
      }
      attachments.push(blob);
      attachedFileNames.push(origName);
    } catch (err) {
      failedDriveFiles.push((fallbackName || fileId) + ' (' + (err && err.message ? err.message : 'akses ditolak') + ')');
    }
  }

  // 1) Attach all proposal Drive files stored on the pengajuan directly as REAL file attachments (no Drive link, no copy required)
  var attachDriveFiles = Array.isArray(p.attachment_drive_files) ? p.attachment_drive_files : [];
  attachDriveFiles.forEach(function(item) {
    var fileId = extractDriveIdGas_((item && item.file_id) || '');
    pushDriveFileAsAttachment_(fileId, item && item.name);
  });

  // 2) Also fetch any extra Drive links entered by TU and attach them as REAL file attachments
  var driveLinks = Array.isArray(p.drive_links) ? p.drive_links : [];
  driveLinks.forEach(function(item) {
    var fileId = extractDriveIdGas_((item && (item.file_id || item.url)) || '');
    pushDriveFileAsAttachment_(fileId, item && (item.label || item.name || item.url));
  });

  // 3) Attach uploaded local files (sent as base64 from SIPOSE)
  var localFiles = Array.isArray(p.local_files) ? p.local_files : [];
  localFiles.forEach(function(lf) {
    if (!lf || !lf.base64) return;
    try {
      var bytes = Utilities.base64Decode(lf.base64);
      var fname = String(lf.name || 'lampiran').trim();
      var blob = Utilities.newBlob(bytes, lf.mime_type || 'application/octet-stream', fname);
      attachments.push(blob);
      attachedFileNames.push(fname);
    } catch (err) {
      // skip invalid file
    }
  });

  // Prevent sending a misleading email with 0 attachments when requested Drive files failed to load
  if (failedDriveFiles.length > 0 && attachments.length === 0) {
    return jsonOut_({
      success: false,
      failedDriveFiles: failedDriveFiles,
      message: 'Gagal melampirkan file dari Google Drive: ' + failedDriveFiles.join('; ') + '. Pastikan file ada di Drive akun script GAS dan izin oauthScopes mencakup "https://www.googleapis.com/auth/drive".'
    });
  }

  // 4) Build HTML & plain-text email body listing attached FILE names (no Drive links)
  var attachedRowsHtml = attachedFileNames.length > 0
    ? '<ul style="margin:6px 0;padding-left:18px;">' + attachedFileNames.map(function(name) {
        return '<li>' + escapeHtml_(name) + '</li>';
      }).join('') + '</ul>'
    : '<p style="color:#64748b;margin:4px 0;">Tidak ada berkas lampiran pada pengajuan ini.</p>';

  var notesHtml = [
    p.catatan_kurikulum ? '<p><strong>Catatan Kurikulum:</strong><br>' + escapeHtml_(p.catatan_kurikulum).replace(/\\n/g, '<br>') + '</p>' : '',
    p.catatan_kesiswaan ? '<p><strong>Catatan Kesiswaan:</strong><br>' + escapeHtml_(p.catatan_kesiswaan).replace(/\\n/g, '<br>') + '</p>' : '',
    p.catatan_kepsek ? '<p><strong>Catatan Kepala Sekolah:</strong><br>' + escapeHtml_(p.catatan_kepsek).replace(/\\n/g, '<br>') + '</p>' : '',
    p.catatan_tu ? '<p><strong>Catatan Pengantar TU:</strong><br>' + escapeHtml_(p.catatan_tu).replace(/\\n/g, '<br>') + '</p>' : ''
  ].join('');

  var htmlBody =
    '<div style="font-family:Arial,sans-serif;max-width:640px;color:#0f172a;line-height:1.5;">' +
    '<div style="background:#0f172a;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;">' +
    '<div style="font-size:12px;opacity:.8;">' + escapeHtml_(p.nama_sekolah || 'SIPOSE') + ' &rarr; ' + escapeHtml_(p.nama_yayasan || 'Yayasan') + '</div>' +
    '<div style="font-size:18px;font-weight:bold;margin-top:4px;">Pengajuan Anggaran Resmi</div>' +
    '</div>' +
    '<div style="border:1px solid #e2e8f0;border-top:none;padding:20px;border-radius:0 0 10px 10px;">' +
    '<p>Assalamu\\'alaikum / Salam hormat,</p>' +
    '<p>Bersama ini kami teruskan pengajuan anggaran yang telah disetujui Kepala Sekolah untuk ditinjau oleh Direksi Yayasan:</p>' +
    '<table style="width:100%;border-collapse:collapse;font-size:13px;margin:14px 0;">' +
    '<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;width:36%;">No. Pengajuan</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:bold;">' + escapeHtml_(p.nomor_pengajuan) + '</td></tr>' +
    '<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;">Unit / Pengusul</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">' + escapeHtml_(p.unit) + ' &middot; ' + escapeHtml_(p.pengusul_nama) + '</td></tr>' +
    '<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;">Nama Program</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:bold;">' + escapeHtml_(p.nama_program) + '</td></tr>' +
    '<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;">Pos RAPBS</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">' + escapeHtml_(p.kode_anggaran) + ' &middot; ' + escapeHtml_(p.nama_pos_anggaran) + '</td></tr>' +
    '<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;">Sumber Dana</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">' + escapeHtml_(p.sumber_dana) + ' (BOS: ' + formatRupiahGas_(p.nominal_riil_bos) + ' / Kas: ' + formatRupiahGas_(p.nominal_riil_kas) + ')</td></tr>' +
    '<tr><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#475569;">Total Nominal</td><td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:bold;color:#0f766e;">' + formatRupiahGas_(p.nominal_pengajuan) + '</td></tr>' +
    '</table>' +
    notesHtml +
    '<div style="margin-top:14px;"><strong>Lampiran Berkas (terlampir langsung sebagai file email):</strong>' + attachedRowsHtml + '</div>' +
    '<p style="margin-top:16px;font-size:12px;color:#475569;">Total berkas terlampir langsung pada email ini: <strong>' + attachments.length + ' berkas</strong>. Bapak/Ibu dapat membalas email ini atau langsung memproses persetujuan melalui aplikasi SIPOSE.</p>' +
    '</div></div>';

  var plainBody =
    'Pengajuan Anggaran Resmi - ' + (p.nomor_pengajuan || '') + '\\n' +
    'Unit: ' + (p.unit || '') + '\\n' +
    'Program: ' + (p.nama_program || '') + '\\n' +
    'Total: ' + formatRupiahGas_(p.nominal_pengajuan) + '\\n' +
    'Lampiran terlampir: ' + (attachedFileNames.length > 0 ? attachedFileNames.join(', ') : '0 file') + '.';

  var mailOptions = {
    htmlBody: htmlBody,
    attachments: attachments
  };
  if (p.cc) mailOptions.cc = String(p.cc).trim();

  try {
    GmailApp.sendEmail(to, subject, plainBody, mailOptions);
    var threadId = '';
    var messageId = '';
    try {
      Utilities.sleep(800);
      var threads = GmailApp.search('in:sent subject:"' + String(p.nomor_pengajuan || '').replace(/"/g, '') + '"', 0, 1);
      if (threads.length > 0) {
        threadId = threads[0].getId();
        var msgs = threads[0].getMessages();
        if (msgs.length > 0) messageId = msgs[msgs.length - 1].getId();
      }
    } catch (eSearch) {
      // optional metadata lookup failure does not negate sent email
    }
    return jsonOut_({
      success: true,
      threadId: threadId,
      messageId: messageId,
      sentAt: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'dd/MM/yyyy HH:mm'),
      copiedFiles: copiedFiles,
      failedDriveFiles: failedDriveFiles
    });
  } catch (err) {
    return jsonOut_({
      success: false,
      copiedFiles: copiedFiles,
      failedDriveFiles: failedDriveFiles,
      message: 'Gagal mengirim email via GmailApp: ' + err.message
    });
  }
}

function handleSyncEmailReplies_(payload) {
  var items = Array.isArray(payload.items) ? payload.items : [];
  var replies = [];
  var checkedCount = 0;

  items.forEach(function(it) {
    if (!it || !it.pengajuan_id) return;
    checkedCount++;
    var known = {};
    (it.known_message_ids || []).forEach(function(id) { known[String(id)] = true; });
    var threadMap = {};
    var threadsToScan = [];
    var addThread = function(th) {
      if (!th) return;
      var tid = th.getId();
      if (threadMap[tid]) return;
      threadMap[tid] = true;
      threadsToScan.push(th);
    };
    if (it.thread_id) {
      try { addThread(GmailApp.getThreadById(String(it.thread_id))); } catch (e) {}
    }
    if (it.nomor_pengajuan) {
      try {
        var found = GmailApp.search('subject:"' + String(it.nomor_pengajuan).replace(/"/g, '') + '"', 0, 10);
        found.forEach(function(th) { addThread(th); });
      } catch (e) {}
    }
    if (threadsToScan.length === 0) return;

    var myEmail = '';
    try { myEmail = String(Session.getActiveUser().getEmail() || '').toLowerCase(); } catch (e) {}

    threadsToScan.forEach(function(thread) {
      var thId = thread.getId();
      var msgs = thread.getMessages();
      var isOriginalOutboundThread = Boolean(it.thread_id && thId === String(it.thread_id));
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        var mId = m.getId();
        if (known[mId]) continue;
        // Skip original outbound proposal message on index 0
        if (i === 0) {
          var fromLower = String(m.getFrom() || '').toLowerCase();
          var subjLower = String(m.getSubject() || '').toLowerCase();
          if (isOriginalOutboundThread || (myEmail && fromLower.indexOf(myEmail) !== -1 && (subjLower.indexOf('pengajuan anggaran:') !== -1 || subjLower.indexOf('[sipose]') !== -1))) {
            continue;
          }
        }
        var bodyText = stripQuotedReply_(m.getPlainBody());
        var attNames = m.getAttachments().map(function(a) { return a.getName(); });
        replies.push({
          pengajuan_id: it.pengajuan_id,
          thread_id: thId,
          message_id: mId,
          from: m.getFrom(),
          date: Utilities.formatDate(m.getDate(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss'),
          body: bodyText || '(Balasan email tanpa teks)',
          attachment_names: attNames
        });
      }
    });
  });

  return jsonOut_({
    success: true,
    checkedCount: checkedCount,
    replies: replies
  });
}

function getOrCreateUnitFolder_(rootFolder, unitRaw) {
  var unitName = String(unitRaw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, '')
    .replace(/\s+/g, ' ');
  if (!unitName) return rootFolder;
  var folders = rootFolder.getFoldersByName(unitName);
  while (folders.hasNext()) {
    var existing = folders.next();
    if (!existing.isTrashed()) return existing;
  }
  return rootFolder.createFolder(unitName);
}

function handleUploadFiles_(payload) {
  var list = Array.isArray(payload.files) ? payload.files.slice(0, 5) : [];
  if (list.length === 0) {
    return jsonOut_({ success: true, files: [] });
  }
  var rootFolder = null;
  var destFolderId = extractDriveIdGas_(payload.folder_id || '13_Z4ML_0CQ6DRVkcmRHXf18PpwdqJa_i');
  if (destFolderId) {
    try { rootFolder = DriveApp.getFolderById(destFolderId); } catch (err) { rootFolder = null; }
  }
  if (!rootFolder) rootFolder = DriveApp.getRootFolder();

  var destFolder = getOrCreateUnitFolder_(rootFolder, payload.unit || '');
  var uploadedBy = String(payload.uploaded_by || 'Sistem').trim();
  var nowStr = Utilities.formatDate(new Date(), 'Asia/Jakarta', 'dd/MM/yyyy HH:mm');
  var results = [];

  list.forEach(function(item) {
    if (!item || !item.base64) return;
    try {
      var raw = String(item.base64);
      var m = raw.match(/^data:([^;]+);base64,(.+)$/);
      var mime = m ? m[1] : (item.mime_type || 'application/octet-stream');
      var b64 = m ? m[2] : raw;
      var bytes = Utilities.base64Decode(b64);
      var fileName = String(item.name || 'lampiran').trim();
      var blob = Utilities.newBlob(bytes, mime, fileName);
      var created = destFolder.createFile(blob);
      var docId = 'DOC-' + Utilities.getUuid().slice(0, 6).toUpperCase();
      results.push({
        dokumen_id: docId,
        nama_file: fileName,
        stored_name: 'drive:' + created.getId(),
        mime_type: mime,
        size_bytes: bytes.length,
        uploaded_by: uploadedBy,
        uploaded_at: nowStr
      });
    } catch (err) {
      // skip invalid file entry
    }
  });

  return jsonOut_({
    success: true,
    folder_name: destFolder.getName(),
    folder_id: destFolder.getId(),
    files: results
  });
}

function handleDownloadFile_(payload) {
  var fileId = extractDriveIdGas_(payload.file_id || '');
  if (!fileId) {
    return jsonOut_({ success: false, message: 'ID file Google Drive tidak valid.' });
  }
  try {
    var file = DriveApp.getFileById(fileId);
    var mime = file.getMimeType();
    var blob;
    if (mime === MimeType.GOOGLE_DOCS || mime === MimeType.GOOGLE_SHEETS || mime === MimeType.GOOGLE_SLIDES) {
      blob = file.getAs(MimeType.PDF);
    } else {
      blob = file.getBlob();
    }
    return jsonOut_({
      success: true,
      name: file.getName(),
      mime_type: blob.getContentType(),
      base64: Utilities.base64Encode(blob.getBytes())
    });
  } catch (err) {
    return jsonOut_({ success: false, message: 'Gagal membaca file Drive: ' + err.message });
  }
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : '{}');
  } catch (err) {
    return jsonOut_({ success: false, message: 'Payload JSON tidak valid.' });
  }

  if (!verifyGasSecret_(body.secret)) {
    return jsonOut_({ success: false, message: 'Unauthorized GAS secret.' });
  }

  if (body.action === 'upload_files') {
    return handleUploadFiles_(body.payload || {});
  }
  if (body.action === 'download_file') {
    return handleDownloadFile_(body.payload || {});
  }
  if (body.action === 'send_yayasan_email') {
    return handleSendYayasanEmail_(body.payload || {});
  }
  if (body.action === 'sync_email_replies') {
    return handleSyncEmailReplies_(body.payload || {});
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var payload = body.sheets || {};
  var headersMap = body.headers || {};
  var updated = [];

  Object.keys(payload).forEach(function(sheetName) {
    var rows = payload[sheetName] || [];
    var sh = ss.getSheetByName(sheetName);
    if (!sh) {
      sh = ss.insertSheet(sheetName);
    }
    var hdr = headersMap[sheetName];
    if (hdr && hdr.length > 0) {
      var fullValues = [hdr].concat(rows);
      sh.clearContents();
      if (fullValues.length > 0) {
        sh.getRange(1, 1, fullValues.length, hdr.length).setValues(
          fullValues.map(function(r) {
            var padded = [];
            for (var i = 0; i < hdr.length; i++) {
              padded.push(r[i] !== undefined && r[i] !== null ? r[i] : '');
            }
            return padded;
          })
        );
      }
      updated.push(sheetName);
    }
  });

  return jsonOut_({ success: true, updatedSheets: updated });
}`;

function extractSpreadsheetIdInput(raw: string): string {
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }
  return trimmed;
}

export function PengaturanView({
  token,
  user,
  settings,
  connectedDatabases,
  onRefresh,
  onSyncedToSheets,
  onNotify,
}: PengaturanViewProps) {
  const canManage = user.role === 'Super Admin' || user.role === 'Kepala Sekolah';

  const [activeTab, setActiveTab] = useState<PengaturanTab>('koneksi');

  // Umum (SETTING_APP) form state
  const [namaSekolah, setNamaSekolah] = useState(settings?.nama_sekolah || 'SMPIT PONDOK DUTA');
  const [namaYayasan, setNamaYayasan] = useState(settings?.nama_yayasan || '');
  const [tahunAjaran, setTahunAjaran] = useState(settings?.tahun_ajaran || '2026/2027');
  const [spreadsheetId, setSpreadsheetId] = useState(
    settings?.spreadsheet_id || '1JI0NjVKcQzwlr5JDUgjGiQFz_3C-fTKJCFZqPhXFVY8'
  );
  const [driveFolderId, setDriveFolderId] = useState(settings?.drive_root_folder_id || '');
  const [driveCopyFolderId, setDriveCopyFolderId] = useState(settings?.drive_copy_folder_id || '');
  const [emailYayasanDefault, setEmailYayasanDefault] = useState(
    settings?.email_yayasan_default || ''
  );
  const [emailYayasanCc, setEmailYayasanCc] = useState(settings?.email_yayasan_cc || '');
  const [autoEmailYayasan, setAutoEmailYayasan] = useState(settings?.auto_email_yayasan ?? true);
  const [gasWebappUrl, setGasWebappUrl] = useState(settings?.gas_webapp_url || '');
  const [savingSettings, setSavingSettings] = useState(false);

  // Google Auth & Main Spreadsheet Metadata
  const [googleUser, setGoogleUser] = useState<FirebaseUser | null>(null);
  const [googleToken, setGoogleToken] = useState<string | null>(getGoogleAccessToken());
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);

  const [metadata, setMetadata] = useState<SpreadsheetMetadata | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(null);

  // GAS Snippet Drawer
  const [showGasCode, setShowGasCode] = useState(false);

  // TiDB Cloud Hybrid Storage status
  const [tidbStatus, setTidbStatus] = useState<TidbStatusInfo | null>(null);
  const [tidbFetchError, setTidbFetchError] = useState('');
  const [loadingTidb, setLoadingTidb] = useState(false);
  const [migratingTidb, setMigratingTidb] = useState(false);

  const loadTidbStatus = useCallback(async () => {
    if (!canManage) return;
    setLoadingTidb(true);
    setTidbFetchError('');
    try {
      const res = await apiRequest<{ success: boolean; data: TidbStatusInfo }>(
        '/api/tidb/status',
        { token }
      );
      if (res.success) {
        setTidbStatus(res.data);
      }
    } catch (err) {
      setTidbStatus(null);
      setTidbFetchError(
        err instanceof Error ? err.message : 'Endpoint backend /api/tidb/status belum merespons.'
      );
    } finally {
      setLoadingTidb(false);
    }
  }, [canManage, token]);

  useEffect(() => {
    void loadTidbStatus();
  }, [loadTidbStatus]);

  async function handleMigrateTidb() {
    setMigratingTidb(true);
    try {
      const res = await apiRequest<{ success: boolean; message: string; data?: TidbStatusInfo }>(
        '/api/tidb/migrate',
        { method: 'POST', token }
      );
      if (res.data) setTidbStatus(res.data);
      onNotify('success', res.message || 'Data inti berhasil disinkronkan ke TiDB Cloud.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal migrasi ke TiDB Cloud.');
      void loadTidbStatus();
    } finally {
      setMigratingTidb(false);
    }
  }

  useEffect(() => {
    if (!settings) return;
    setNamaSekolah(settings.nama_sekolah);
    setNamaYayasan(settings.nama_yayasan);
    setTahunAjaran(settings.tahun_ajaran);
    setSpreadsheetId(settings.spreadsheet_id);
    setDriveFolderId(settings.drive_root_folder_id);
    setDriveCopyFolderId(settings.drive_copy_folder_id || '');
    setEmailYayasanDefault(settings.email_yayasan_default || '');
    setEmailYayasanCc(settings.email_yayasan_cc || '');
    setAutoEmailYayasan(settings.auto_email_yayasan ?? true);
    setGasWebappUrl(settings.gas_webapp_url || '');
  }, [settings]);

  useEffect(() => {
    const unsub = initGoogleAuth(
      (fbUser, accessToken) => {
        setGoogleUser(fbUser);
        setGoogleToken(accessToken);
      },
      () => {
        setGoogleUser(null);
        setGoogleToken(null);
        setMetadata(null);
      }
    );
    return () => unsub();
  }, []);

  const loadMetadata = useCallback(
    async (activeGoogleToken: string, targetId: string) => {
      if (!targetId.trim()) return;
      setLoadingMeta(true);
      try {
        const meta = await fetchSpreadsheetMetadata(targetId, activeGoogleToken);
        setMetadata(meta);
      } catch (err) {
        setMetadata(null);
        onNotify(
          'error',
          err instanceof Error
            ? err.message
            : 'Gagal memeriksa struktur Google Spreadsheet.'
        );
      } finally {
        setLoadingMeta(false);
      }
    },
    [onNotify]
  );

  useEffect(() => {
    if (googleToken && spreadsheetId) {
      loadMetadata(googleToken, spreadsheetId);
    }
  }, [googleToken, spreadsheetId, loadMetadata]);

  async function handleGoogleSignIn() {
    setIsGoogleSigningIn(true);
    try {
      const res = await googleSignIn();
      setGoogleUser(res.user);
      setGoogleToken(res.accessToken);
      onNotify(
        'success',
        `Terhubung dengan akun Google ${res.user.email || res.user.displayName || ''}.`
      );
      await loadMetadata(res.accessToken, spreadsheetId);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Gagal masuk dengan Google.'
      );
    } finally {
      setIsGoogleSigningIn(false);
    }
  }

  async function handleGoogleDisconnect() {
    await googleSignOut();
    setGoogleUser(null);
    setGoogleToken(null);
    setMetadata(null);
    onNotify('success', 'Koneksi Google Sheets diputuskan.');
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const cleanedId = extractSpreadsheetIdInput(spreadsheetId);
      setSpreadsheetId(cleanedId);
      const res = await apiRequest<{ success: boolean; message: string; data: AppSettings }>(
        '/api/settings',
        {
          method: 'PUT',
          token,
          body: {
            nama_sekolah: namaSekolah,
            nama_yayasan: namaYayasan,
            tahun_ajaran: tahunAjaran,
            spreadsheet_id: cleanedId,
            drive_root_folder_id: driveFolderId,
            drive_copy_folder_id: driveCopyFolderId,
            email_yayasan_default: emailYayasanDefault,
            email_yayasan_cc: emailYayasanCc,
            auto_email_yayasan: autoEmailYayasan,
            gas_webapp_url: gasWebappUrl,
          },
        }
      );
      if (
        (isLikelyStaticHost() || hasDirectGasConfig()) &&
        res.data.gas_webapp_url !== undefined
      ) {
        setConfiguredGasUrl(res.data.gas_webapp_url || '');
      }
      onNotify('success', res.message);
      await onRefresh();
      if (googleToken && res.data.spreadsheet_id) {
        await loadMetadata(googleToken, res.data.spreadsheet_id);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleSaveGasUrlOnly(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const cleanedGasUrl =
        isLikelyStaticHost() || hasDirectGasConfig()
          ? setConfiguredGasUrl(gasWebappUrl)
          : gasWebappUrl.trim();
      setGasWebappUrl(cleanedGasUrl);
      const res = await apiRequest<{ success: boolean; message: string; data: AppSettings }>(
        '/api/settings',
        {
          method: 'PUT',
          token,
          body: {
            gas_webapp_url: cleanedGasUrl,
          },
        }
      );
      if (
        (isLikelyStaticHost() || hasDirectGasConfig()) &&
        res.data.gas_webapp_url !== undefined
      ) {
        setConfiguredGasUrl(res.data.gas_webapp_url || '');
      }
      onNotify('success', res.message || 'Konfigurasi URL GAS berhasil diperbarui.');
      await onRefresh();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan URL GAS.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleCopyGasCode() {
    try {
      await navigator.clipboard.writeText(GAS_BRIDGE_SNIPPET);
      onNotify('success', 'Kode bridge Google Apps Script berhasil disalin ke clipboard.');
    } catch {
      onNotify('error', 'Gagal menyalin kode ke clipboard. Silakan blok dan salin secara manual.');
    }
  }

  const existingSheetTitles = metadata ? metadata.sheets.map((s) => s.title) : [];
  const missingSchemas = metadata
    ? SIPOSE_SHEET_SCHEMAS.filter((s) => !existingSheetTitles.includes(s.name))
    : [];

  async function executeConfirmedAction() {
    if (!confirmModal) return;
    const modalAction = confirmModal;
    setConfirmModal(null);

    if (modalAction.type === 'pull-usulan-guru') {
      setSyncBusy(true);
      try {
        try {
          const res = await apiRequest<{ success: boolean; message: string }>(
            '/api/rujukan/sync-usulan-guru',
            { method: 'POST', token }
          );
          await onRefresh();
          onNotify('success', res.message);
          return;
        } catch {
          if (!googleToken) {
            throw new Error(
              'GAS Web App gagal/belum terpasang. Silakan klik "Sign in with Google" di kanan atas untuk membaca sheet USULAN_GURU.'
            );
          }
          const rows = await readExternalReferralSheet(spreadsheetId, 'USULAN_GURU', googleToken);
          const importRes = await apiRequest<{ success: boolean; message: string }>(
            '/api/rujukan/import',
            {
              method: 'POST',
              token,
              body: { db_id: 'DB-UTAMA', rows },
            }
          );
          await onRefresh();
          onNotify('success', importRes.message);
        }
      } catch (err) {
        onNotify(
          'error',
          err instanceof Error ? err.message : 'Gagal menarik data sheet USULAN_GURU.'
        );
      } finally {
        setSyncBusy(false);
      }
      return;
    }

    if (modalAction.type === 'gas-pull' || modalAction.type === 'gas-push') {
      setSyncBusy(true);
      try {
        const res = await apiRequest<{ success: boolean; message: string }>('/api/sheets/sync-gas', {
          method: 'POST',
          token,
          body: { direction: modalAction.type === 'gas-pull' ? 'pull' : 'push' },
        });
        await onRefresh();
        if (modalAction.type === 'gas-push') {
          onSyncedToSheets?.();
        }
        onNotify('success', res.message);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Sinkronisasi GAS gagal.');
      } finally {
        setSyncBusy(false);
      }
      return;
    }

    if (!googleToken) {
      onNotify('error', 'Silakan hubungkan akun Google Anda terlebih dahulu.');
      return;
    }

    setSyncBusy(true);
    try {
      if (modalAction.type === 'create-sheets') {
        await createMissingSheets(spreadsheetId, missingSchemas, googleToken);
        onNotify(
          'success',
          `${missingSchemas.length} sheet baru berhasil dibuat beserta kolom headernya.`
        );
        await loadMetadata(googleToken, spreadsheetId);
      } else if (modalAction.type === 'push-sheets') {
        const exportRes = await apiRequest<{
          success: boolean;
          data: Record<string, Array<Array<string | number>>>;
        }>('/api/sheets/export-payload', { token });

        await pushAllSheetsData(
          spreadsheetId,
          exportRes.data,
          existingSheetTitles,
          googleToken
        );
        await apiRequest('/api/sheets/mark-synced', { method: 'POST', token });
        await loadMetadata(googleToken, spreadsheetId);
        await onRefresh();
        onSyncedToSheets?.();
        onNotify('success', 'Seluruh data SIPOSE berhasil disinkronkan ke Google Sheets.');
      } else if (modalAction.type === 'pull-sheets') {
        const availableSet = new Set(existingSheetTitles);
        const targetTabs = [
          'SETTING_APP',
          'MASTER_RAPBS',
          'USULAN_PROGRAM',
          'PENGAJUAN',
          'APPROVAL_LOG',
          'MASTER_USER',
          'USULAN_GURU',
        ];
        const importPayload: Record<string, string[][]> = {};
        for (const tab of targetTabs) {
          if (availableSet.has(tab)) {
            importPayload[tab] = await readSheetRows(spreadsheetId, tab, googleToken);
          }
        }
        const importRes = await apiRequest<{ success: boolean; message: string }>(
          '/api/sheets/import',
          {
            method: 'POST',
            token,
            body: importPayload,
          }
        );
        await onRefresh();
        onNotify('success', importRes.message);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Proses sinkronisasi Google Sheets gagal.'
      );
    } finally {
      setSyncBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageBanner
        tone="cobalt"
        icon={Settings}
        eyebrow="Konfigurasi Inti & Integrasi Google Sheets"
        title="Pengaturan Sistem & Database"
        description="Kelola identitas sekolah, tahun anggaran aktif, koneksi database, serta sinkronisasi data dan email pengajuan secara terpusat."
        actions={
          !googleToken ? (
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={isGoogleSigningIn}
              className="inline-flex items-center gap-2.5 rounded-xl border border-white/30 bg-white px-4 h-10 text-sm font-semibold text-slate-900 hover:bg-blue-50 transition-colors shadow-sm whitespace-nowrap disabled:opacity-60"
            >
              <svg
                className="h-4 w-4 shrink-0"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 48 48"
                aria-hidden="true"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>{isGoogleSigningIn ? 'Menghubungkan...' : 'Sign in with Google'}</span>
            </button>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200/80 bg-white px-3.5 py-2 shadow-sm">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              <span className="text-xs font-semibold text-emerald-950 max-w-[200px] truncate">
                {googleUser?.email || googleUser?.displayName || 'Google Terhubung'}
              </span>
              <button
                type="button"
                onClick={handleGoogleDisconnect}
                className="ml-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 whitespace-nowrap"
              >
                Putuskan
              </button>
            </div>
          )
        }
      />

      {/* Tab Navigation */}
      <div className="border-b border-slate-200 flex flex-wrap gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('koneksi')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'koneksi'
              ? 'border-blue-600 text-blue-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Link2 className="h-4 w-4" />
          <span>Koneksi Database &amp; GAS</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('umum')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'umum'
              ? 'border-blue-600 text-blue-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Settings2 className="h-4 w-4" />
          <span>Umum (SETTING_APP)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('skema')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'skema'
              ? 'border-blue-600 text-blue-700'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Table2 className="h-4 w-4" />
          <span>Skema 13 Sheet &amp; Sinkronisasi</span>
        </button>
      </div>

      {/* TAB 1: KONEKSI DATABASE & GAS */}
      {activeTab === 'koneksi' && (
        <div className="space-y-6">
          {/* Architecture Clarification Card */}
          <div className="rounded-2xl border border-blue-200/80 bg-blue-50/70 p-4 flex items-start gap-3">
            <Info className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 leading-relaxed space-y-1">
              <div className="font-bold text-slate-900">
                Arsitektur Penyimpanan Hybrid (TiDB Cloud + Google Spreadsheet + Google Drive)
              </div>
              <p>
                Data inti SIPOSE (user, RAPBS, usulan, pengajuan, log, dan pengaturan) disimpan di{' '}
                <strong>TiDB Cloud</strong>. Khusus <strong>Rujukan Eksternal</strong> (
                <span className="font-mono font-semibold">USULAN_GURU</span>) tetap terkoneksi langsung ke Google Spreadsheet agar rumus{' '}
                <span className="font-mono font-semibold">IMPORTRANGE</span> dengan Portal Guru tetap berjalan. Seluruh <strong>lampiran file</strong> tetap disimpan di Google Drive sehingga database TiDB tetap ringan.
              </p>
            </div>
          </div>

          {/* TiDB Cloud Hybrid Status Card */}
          {canManage && (
            <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div
                    className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${
                      tidbStatus?.connected
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    <Database className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-bold text-slate-900">
                        Status TiDB Cloud (MySQL Compatible)
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                          tidbStatus?.connected
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : tidbStatus?.configured
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : 'border-amber-200 bg-amber-50 text-amber-800'
                        }`}
                      >
                        {tidbStatus?.connected ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5" /> Terhubung
                          </>
                        ) : tidbStatus?.configured ? (
                          <>
                            <AlertTriangle className="h-3.5 w-3.5" /> Gagal Terhubung
                          </>
                        ) : tidbFetchError ? (
                          <>
                            <AlertTriangle className="h-3.5 w-3.5" /> Backend Belum Aktif
                          </>
                        ) : (
                          <>
                            <AlertTriangle className="h-3.5 w-3.5" /> Menunggu Secrets
                          </>
                        )}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {tidbStatus?.connected
                        ? `Database "${tidbStatus.database}" (${tidbStatus.hostMasked}) aktif sebagai penyimpanan utama data inti.`
                        : tidbStatus?.configured
                        ? tidbStatus.lastError || 'Cek kembali host, port, username, dan password TiDB di Secrets server.'
                        : tidbFetchError
                        ? `${tidbFetchError} — Pastikan perubahan terbaru sudah di-push ke GitHub/Netlify dan Environment Variables TIDB_* sudah diisi di dashboard hosting (bukan hanya di AI Studio).`
                        : `Tambahkan env server (${(tidbStatus?.missingEnv || ['TIDB_HOST', 'TIDB_USER', 'TIDB_PASSWORD']).join(', ')}) di Secrets/Environment Variables server hosting untuk mengaktifkan TiDB Cloud.`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadTidbStatus()}
                    disabled={loadingTidb}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingTidb ? 'animate-spin' : ''}`} />
                    Cek Status
                  </button>
                  {user.role === 'Super Admin' && (
                    <button
                      type="button"
                      onClick={() => void handleMigrateTidb()}
                      disabled={migratingTidb || !tidbStatus?.configured}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                    >
                      <CloudUpload className="h-3.5 w-3.5" />
                      {migratingTidb ? 'Menyinkronkan...' : 'Migrasi / Sync ke TiDB'}
                    </button>
                  )}
                </div>
              </div>

              {tidbStatus && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100">
                  {[
                    { label: 'User', value: tidbStatus.tableCounts.users },
                    { label: 'RAPBS', value: tidbStatus.tableCounts.rapbs },
                    { label: 'Usulan Program', value: tidbStatus.tableCounts.usulan },
                    { label: 'Pengajuan TU', value: tidbStatus.tableCounts.pengajuan },
                    { label: 'Log Approval', value: tidbStatus.tableCounts.approval_logs },
                    { label: 'Log Audit', value: tidbStatus.tableCounts.audit_logs },
                    { label: 'Rujukan Eksternal', value: 'Spreadsheet' },
                    { label: 'Lampiran File', value: 'Google Drive' },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl border border-slate-200/70 bg-slate-50/70 px-3 py-2"
                    >
                      <div className="text-[11px] font-medium text-slate-500">{item.label}</div>
                      <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {tidbStatus?.lastSyncAt && (
                <div className="text-[11px] text-slate-500">
                  Sinkronisasi TiDB terakhir: <span className="font-medium text-slate-700">{formatDisplayDate(tidbStatus.lastSyncAt)}</span>
                </div>
              )}
            </div>
          )}

          {/* Connected Database Card */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-bold text-slate-900">
                Database Spreadsheet Utama &amp; Sumber Rujukan
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Seluruh data transaksi SIPOSE dan rujukan aspirasi guru bersumber dari satu spreadsheet utama.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                    <th className="py-3 px-4">Sumber &amp; Peran</th>
                    <th className="py-3 px-4">ID Google Spreadsheet</th>
                    <th className="py-3 px-4">Sheet Sumber</th>
                    <th className="py-3 px-4">Sinkronisasi Terakhir</th>
                    <th className="py-3 px-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {connectedDatabases
                    .filter((d) => d.peran === 'UTAMA')
                    .map((dbItem) => (
                      <tr key={dbItem.db_id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900">{dbItem.nama_sistem}</div>
                          <div className="mt-1 flex items-center gap-2">
                            <span className="inline-flex items-center rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
                              Database Utama (13 Sheet)
                            </span>
                            {(dbItem.gas_webapp_url || settings?.gas_webapp_url) && (
                              <span className="inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                                GAS Terpasang
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-mono text-xs text-slate-700 max-w-[220px] truncate">
                            {dbItem.spreadsheet_id}
                          </div>
                          <a
                            href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(
                              dbItem.spreadsheet_id
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-teal-700 hover:underline mt-0.5"
                          >
                            <span>Buka Spreadsheet</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </td>

                        <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                          PENGAJUAN (+12 Sheet)
                        </td>

                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          {settings?.last_sheets_sync || dbItem.last_sync ? (
                            <div className="font-mono tabular-nums">
                              {formatDisplayDate(settings?.last_sheets_sync || dbItem.last_sync)}
                            </div>
                          ) : (
                            <span className="text-slate-400">Belum disinkronkan</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setActiveTab('skema')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Table2 className="h-3.5 w-3.5" />
                            <span>Kelola 13 Sheet</span>
                          </button>
                        </td>
                      </tr>
                    ))}

                  {/* Built-in USULAN_GURU Row inside DatabaseSipose */}
                  <tr className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">Portal Guru (Aspirasi Guru)</div>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                          Rujukan Read-Only
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="font-mono text-xs text-slate-700 max-w-[220px] truncate">
                        {spreadsheetId}
                      </div>
                      <span className="text-[11px] text-slate-400">
                        Satu file dengan DatabaseSipose
                      </span>
                    </td>

                    <td className="py-3.5 px-4 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                      USULAN_GURU
                    </td>

                    <td className="py-3.5 px-4 text-xs text-slate-600">
                      {connectedDatabases.find((d) => d.db_id === 'DB-UTAMA')?.last_sync ? (
                        <div>
                          <div className="font-mono tabular-nums">
                            {formatDisplayDate(
                              connectedDatabases.find((d) => d.db_id === 'DB-UTAMA')?.last_sync
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {connectedDatabases.find((d) => d.db_id === 'DB-UTAMA')?.total_rows || 0}{' '}
                            baris rujukan
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">Otomatis via GAS / Tarik Manual</span>
                      )}
                    </td>

                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={syncBusy}
                        onClick={() => setConfirmModal({ type: 'pull-usulan-guru' })}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60"
                      >
                        <CloudDownload className="h-3.5 w-3.5" />
                        <span>Tarik USULAN_GURU</span>
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Central GAS Web App Bridge Configuration & Template Code */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-600 flex items-center justify-center">
                  <Code2 className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    GAS Web App Bridge Pusat — Sinkronisasi Otomatis Semua User
                  </h2>
                  <p className="text-xs text-slate-500">
                    Pasang 1 Web App GAS milik Admin pada DatabaseSipose agar user Waka/TU/Kepsek/Yayasan otomatis sinkron tanpa login Google.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGasCode((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 self-start whitespace-nowrap"
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>{showGasCode ? 'Sembunyikan Script GAS' : 'Lihat Script GAS 2-Arah'}</span>
                {showGasCode ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 text-xs text-slate-700 leading-relaxed space-y-1">
              <div>
                <strong>Mengapa disarankan untuk banyak user (Waka, TU, Kepsek, Yayasan)?</strong>
              </div>
              <p>
                Jika hanya mengandalkan tombol <em>Sign in with Google</em>, akun Google pribadi user non-admin tidak memiliki izin ke file Admin. Dengan memasang URL Web App GAS milik Admin di bawah ini (dan menambahkannya ke Environment Variables Netlify sebagai <span className="font-mono font-semibold">VITE_SIPOSE_GAS_URL</span> agar otomatis aktif untuk semua pengguna tanpa input manual), semua user cukup login memakai username SIPOSE biasa dan perubahan langsung tersinkron ke satu <span className="font-mono">DatabaseSipose</span> yang sama.
              </p>
              <p className="pt-1 text-indigo-900">
                <strong>Baru — Mode 100% Netlify + Upload/Download Drive &amp; Email Yayasan 2-Arah:</strong> Script GAS kini mendukung unggah/unduh lampiran langsung ke Google Drive (<span className="font-mono">PENGAJUAN_DOKUMEN</span>), pengiriman email otomatis dengan <strong>lampiran file asli</strong> (bukan link Drive), serta penarikan balasan email dari Gmail pemilik script GAS. Pastikan <span className="font-mono">oauthScopes</span> di <span className="font-mono">appsscript.json</span> menyertakan <span className="font-mono">&quot;https://www.googleapis.com/auth/drive&quot;</span> dan <span className="font-mono">&quot;https://mail.google.com/&quot;</span>, lalu lakukan <strong>Deploy &rarr; Manage deployments &rarr; Edit &rarr; New version</strong>.
              </p>
            </div>

            <form onSubmit={handleSaveGasUrlOnly} className="flex flex-col sm:flex-row gap-3">
              <input
                type="url"
                value={gasWebappUrl}
                onChange={(e) => setGasWebappUrl(e.target.value)}
                disabled={!canManage}
                placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
              />
              {canManage && (
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{savingSettings ? 'Menyimpan...' : 'Simpan URL GAS'}</span>
                </button>
              )}
            </form>

            {canManage && (settings?.gas_webapp_url || gasWebappUrl.trim()) && (
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={() => setConfirmModal({ type: 'gas-pull' })}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2 text-xs font-semibold text-teal-700 hover:bg-teal-100 disabled:opacity-60"
                >
                  <CloudDownload className="h-4 w-4" />
                  <span>Tarik Data via GAS</span>
                </button>
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={() => setConfirmModal({ type: 'gas-push' })}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <CloudUpload className="h-4 w-4" />
                  <span>Kirim Semua via GAS</span>
                </button>
              </div>
            )}

            {showGasCode && (
              <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
                  <span className="text-xs font-mono text-slate-300">
                    Code.gs — Bridge Spreadsheet SIPOSE / Portal Guru
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyGasCode}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Salin Kode GAS</span>
                  </button>
                </div>
                <pre className="p-4 text-xs font-mono text-emerald-300 overflow-x-auto leading-relaxed">
                  {GAS_BRIDGE_SNIPPET}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: UMUM (SETTING_APP) */}
      {activeTab === 'umum' && (
        <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-6 max-w-2xl">
          <div className="flex items-center gap-2.5 mb-5">
            <div className="h-9 w-9 rounded-lg bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center">
              <Database className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Konfigurasi Umum (SETTING_APP)</h2>
              <p className="text-xs text-slate-500">
                Identitas sekolah, tahun anggaran aktif, dan ID Spreadsheet Utama SIPOSE.
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Nama Sekolah Aktif
                </label>
                <input
                  type="text"
                  value={namaSekolah}
                  onChange={(e) => setNamaSekolah(e.target.value)}
                  disabled={!canManage}
                  required
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Tahun Ajaran Aktif
                </label>
                <input
                  type="text"
                  value={tahunAjaran}
                  onChange={(e) => setTahunAjaran(e.target.value)}
                  disabled={!canManage}
                  required
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nama Yayasan
              </label>
              <input
                type="text"
                value={namaYayasan}
                onChange={(e) => setNamaYayasan(e.target.value)}
                disabled={!canManage}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ID Google Spreadsheet Database Utama
              </label>
              <input
                type="text"
                value={spreadsheetId}
                onChange={(e) => setSpreadsheetId(e.target.value)}
                disabled={!canManage}
                required
                placeholder="1JI0NjVKcQzwlr5JDUgjGiQFz_3C-fTKJCFZqPhXFVY8"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
              />
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                <span>Anda bisa menempelkan ID atau URL lengkap Google Spreadsheet</span>
                <a
                  href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-800 font-medium"
                >
                  <span>Buka Spreadsheet</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ID Folder Root Lampiran (Opsional)
              </label>
              <input
                type="text"
                value={driveFolderId}
                onChange={(e) => setDriveFolderId(e.target.value)}
                disabled={!canManage}
                placeholder="Opsional: ID folder arsip"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-teal-600 focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div className="pt-4 mt-4 border-t border-slate-200 space-y-4">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
                  <Mail className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Email Yayasan &amp; Salinan Lampiran Drive (via GAS)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Email otomatis terkirim dari akun pemilik GAS saat TU klik kirim ke Yayasan.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Email Tujuan Yayasan Default
                  </label>
                  <input
                    type="text"
                    value={emailYayasanDefault}
                    onChange={(e) => setEmailYayasanDefault(e.target.value)}
                    disabled={!canManage}
                    placeholder="yayasan@sekolah.sch.id"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none disabled:bg-slate-100"
                  />
                  <span className="text-[11px] text-slate-400 mt-1 block">
                    Bisa lebih dari 1 email, pisahkan dengan koma.
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    CC Email Default (Opsional)
                  </label>
                  <input
                    type="text"
                    value={emailYayasanCc}
                    onChange={(e) => setEmailYayasanCc(e.target.value)}
                    disabled={!canManage}
                    placeholder="bendahara@sekolah.sch.id"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  ID / Link Folder Salinan Lampiran Drive (Opsional)
                </label>
                <input
                  type="text"
                  value={driveCopyFolderId}
                  onChange={(e) => setDriveCopyFolderId(e.target.value)}
                  disabled={!canManage}
                  placeholder="Kosongkan untuk menyimpan di folder utama lampiran per unit"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-blue-600 focus:outline-none disabled:bg-slate-100"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Lampiran pengajuan otomatis disimpan ke subfolder per unit (mis. TK, SD, SMP, SMA, YAYASAN) di dalam folder utama Google Drive.
                </p>
              </div>

              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoEmailYayasan}
                  onChange={(e) => setAutoEmailYayasan(e.target.checked)}
                  disabled={!canManage}
                  className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong>Otomatis centang kirim email</strong> saat TU menaikkan pengajuan yang disetujui Kepala Sekolah ke Yayasan (TU tetap bisa mengubah penerima, menambah link Drive, atau membatalkan centang per pengajuan).
                </span>
              </label>
            </div>

            {settings?.last_sheets_sync && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 font-mono">
                Sinkronisasi terakhir: {formatDisplayDate(settings.last_sheets_sync)}
              </div>
            )}

            {canManage && (
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 transition-colors disabled:opacity-60"
                >
                  <Save className="h-4 w-4" />
                  <span>{savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan Umum'}</span>
                </button>
              </div>
            )}
          </form>
        </div>
      )}

      {/* TAB 3: SKEMA 13 SHEET & SINKRONISASI */}
      {activeTab === 'skema' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] p-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-slate-200">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Sinkronisasi Database Utama (DatabaseSipose)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {googleToken && googleUser
                    ? `Terhubung sebagai ${googleUser.email || googleUser.displayName}`
                    : 'Klik tombol "Sign in with Google" di kanan atas halaman untuk mengaktifkan sinkronisasi 13 sheet.'}
                </p>
              </div>

              {googleToken && (
                <button
                  type="button"
                  onClick={() => loadMetadata(googleToken, spreadsheetId)}
                  disabled={loadingMeta}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap self-start"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingMeta ? 'animate-spin' : ''}`} />
                  <span>Muat Ulang Struktur</span>
                </button>
              )}
            </div>

            {googleToken && metadata ? (
              <div className="pt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    <div className="text-xs">
                      <span className="font-bold text-emerald-900">{metadata.title}</span>
                      <span className="text-emerald-700 ml-2">
                        · {metadata.sheets.length} tab aktif di Google Sheets
                      </span>
                    </div>
                  </div>
                  <a
                    href={metadata.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:underline whitespace-nowrap"
                  >
                    <span>Lihat File</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>

                {canManage && (
                  <div className="flex flex-wrap items-center gap-2.5">
                    {missingSchemas.length > 0 && (
                      <button
                        type="button"
                        disabled={syncBusy}
                        onClick={() => setConfirmModal({ type: 'create-sheets' })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-60 whitespace-nowrap"
                      >
                        <FolderPlus className="h-4 w-4" />
                        <span>Bangun {missingSchemas.length} Sheet Baru</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={syncBusy}
                      onClick={() => setConfirmModal({ type: 'pull-sheets' })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2 text-xs font-semibold text-teal-700 hover:bg-teal-100 disabled:opacity-60 whitespace-nowrap"
                    >
                      <CloudDownload className="h-4 w-4" />
                      <span>Tarik Data dari Sheets</span>
                    </button>
                    <button
                      type="button"
                      disabled={syncBusy}
                      onClick={() => setConfirmModal({ type: 'push-sheets' })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                    >
                      <CloudUpload className="h-4 w-4" />
                      <span>{syncBusy ? 'Menyinkronkan...' : 'Kirim Data ke Sheets'}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="pt-5 text-xs text-slate-500">
                Setelah masuk dengan Google, Anda dapat membangun sheet baru yang belum ada, menarik
                data dari Spreadsheet ke SIPOSE, atau mengirim pembaruan SIPOSE ke Google Sheets.
              </div>
            )}
          </div>

          {/* 13 Sheet Schema Table */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-[0_1px_3px_rgba(15,23,42,0.04),0_6px_20px_-10px_rgba(15,23,42,0.05)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Table2 className="h-4 w-4 text-teal-700" />
                <h3 className="text-sm font-bold text-slate-900">
                  Struktur 13 Sheet Database Utama SIPOSE
                </h3>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {SIPOSE_SHEET_SCHEMAS.length} skema tabel
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                    <th className="py-2.5 px-4">Nama Sheet</th>
                    <th className="py-2.5 px-4">Fungsi Tabel</th>
                    <th className="py-2.5 px-4 text-right">Kolom</th>
                    <th className="py-2.5 px-4">Status di Spreadsheet</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {SIPOSE_SHEET_SCHEMAS.map((schema) => {
                    const exists = metadata ? existingSheetTitles.includes(schema.name) : null;
                    return (
                      <tr key={schema.name} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">
                          {schema.name}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">
                          {schema.description}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-500">
                          {schema.headers.length}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          {exists === null ? (
                            <span className="text-xs text-slate-400">Menunggu koneksi Google</span>
                          ) : exists ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              Tersedia
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                              Belum Ada
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Mutating Google Sheets / DB */}
      <Modal
        open={Boolean(confirmModal)}
        onClose={() => setConfirmModal(null)}
        title="Konfirmasi Tindakan Database"
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 leading-relaxed">
              {confirmModal?.type === 'create-sheets' && (
                <>
                  Aplikasi akan membuat{' '}
                  <strong>{missingSchemas.length} tab sheet baru</strong> beserta baris header di
                  spreadsheet <strong>{metadata?.title || spreadsheetId}</strong>:{' '}
                  <span className="font-mono">
                    {missingSchemas.map((s) => s.name).join(', ')}
                  </span>
                  .
                </>
              )}
              {confirmModal?.type === 'push-sheets' && (
                <>
                  Operasi ini akan menulis ulang data pada seluruh{' '}
                  <strong>13 sheet</strong> di Google Spreadsheet{' '}
                  <strong>{metadata?.title || spreadsheetId}</strong> agar sesuai dengan data
                  terbaru di aplikasi SIPOSE (kolom password pada MASTER_USER tetap disamarkan).
                </>
              )}
              {confirmModal?.type === 'pull-sheets' && (
                <>
                  Operasi ini akan membaca baris terbaru dari sheet{' '}
                  <span className="font-mono">
                    SETTING_APP, MASTER_RAPBS, USULAN_PROGRAM, PENGAJUAN, MASTER_USER, USULAN_GURU
                  </span>{' '}
                  di Google Spreadsheet <strong>{metadata?.title || spreadsheetId}</strong> dan
                  memperbarui data kerja lokal SIPOSE.
                </>
              )}
              {confirmModal?.type === 'pull-usulan-guru' && (
                <>
                  Aplikasi akan membaca sheet <span className="font-mono">USULAN_GURU</span> dari{' '}
                  <strong>DatabaseSipose</strong> (melalui GAS Bridge atau Google Sheets API) dan
                  memperbarui daftar Rujukan Eksternal (Portal Guru).
                </>
              )}
              {confirmModal?.type === 'gas-pull' && (
                <>
                  Server SIPOSE akan menarik data terbaru (
                  <span className="font-mono">
                    SETTING_APP, MASTER_USER, MASTER_RAPBS, USULAN_PROGRAM, PENGAJUAN, USULAN_GURU
                  </span>
                  ) dari Google Spreadsheet melalui URL Web App GAS yang tersimpan dan memperbarui
                  tampilan aplikasi.
                </>
              )}
              {confirmModal?.type === 'gas-push' && (
                <>
                  Server SIPOSE akan mengirim seluruh data 13 sheet inti pada aplikasi ke Google
                  Spreadsheet <span className="font-mono">DatabaseSipose</span> melalui URL Web App
                  GAS yang tersimpan (sheet <span className="font-mono">USULAN_GURU</span> tetap
                  aman dan tidak diubah).
                </>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setConfirmModal(null)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={executeConfirmedAction}
              className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              Ya, Lanjutkan
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
