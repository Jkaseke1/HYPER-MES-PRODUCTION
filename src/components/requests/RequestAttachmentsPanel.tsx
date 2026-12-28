import { useRef, useState } from 'react';
import { Download, FileText, Loader2, Paperclip, Trash2, Upload } from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import {
  deleteRequestAttachment,
  getSignedAttachmentUrl,
  uploadRequestAttachment,
} from '../../lib/requestsService';
import type { AttachmentCategory, RequestAttachment } from '../../types/requests';

const CATEGORY_OPTIONS: Array<{ value: AttachmentCategory; label: string }> = [
  { value: 'invoice', label: 'Supplier Invoice' },
  { value: 'quote', label: 'Quotation' },
  { value: 'proof_of_payment', label: 'Proof of Payment' },
  { value: 'receipt', label: 'Expense Receipt' },
  { value: 'medical_note', label: 'Medical Certificate' },
  { value: 'photo', label: 'Breakdown / Asset Photo' },
  { value: 'work_order_doc', label: 'Work Order / Spec' },
  { value: 'supporting_doc', label: 'Supporting Document' },
];

interface RequestAttachmentsPanelProps {
  requestId: string;
  attachments: RequestAttachment[];
  canUpload?: boolean;
  canDelete?: boolean;
  defaultCategory?: AttachmentCategory;
  requiredLabels?: string[];
  onChanged: () => void;
}

export default function RequestAttachmentsPanel({
  requestId,
  attachments,
  canUpload = false,
  canDelete = false,
  defaultCategory = 'supporting_doc',
  requiredLabels = [],
  onChanged,
}: RequestAttachmentsPanelProps) {
  const { user } = useAuth();
  const [category, setCategory] = useState<AttachmentCategory>(defaultCategory);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !user?.id) return;

    if (file.size > 15 * 1024 * 1024) {
      toast.error('File exceeds the 15 MB maximum limit.');
      return;
    }

    setUploading(true);
    try {
      await uploadRequestAttachment(requestId, file, category, user.id);
      toast.success(`Uploaded "${file.name}"`);
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to upload attachment.');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function handleView(att: RequestAttachment) {
    try {
      const url = await getSignedAttachmentUrl(att.storage_path);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      toast.error(err?.message || 'Unable to generate secure download link.');
    }
  }

  async function handleDelete(att: RequestAttachment) {
    if (!window.confirm(`Remove attachment "${att.file_name}"?`)) return;
    setDeletingId(att.id);
    try {
      await deleteRequestAttachment(att);
      toast.success('Attachment removed.');
      onChanged();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to remove attachment.');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Paperclip className="h-4 w-4 text-teal-600" />
          <h3 className="text-sm font-bold text-slate-800">
            Supporting Documents ({attachments.length})
          </h3>
        </div>
        {requiredLabels.length > 0 && (
          <p className="text-xs text-amber-700">
            Expected: {requiredLabels.join(' · ')}
          </p>
        )}
      </div>

      {canUpload && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-3">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as AttachmentCategory)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 focus:border-teal-500 focus:outline-none"
          >
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#0c1f2e] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#16364e]">
            {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {uploading ? 'Uploading...' : 'Upload Document'}
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv,.doc,.docx"
              onChange={handleFileSelect}
              disabled={uploading}
              className="hidden"
            />
          </label>
          <span className="text-[11px] text-slate-500">PDF, JPG, PNG, Excel, Word, CSV · max 15 MB (private storage)</span>
        </div>
      )}

      {attachments.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50/50 py-6 text-center text-slate-400">
          <FileText className="mx-auto mb-1.5 h-6 w-6 opacity-50" />
          <p className="text-xs">No supporting documents attached yet.</p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
          {attachments.map((att) => (
            <div key={att.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-slate-50">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                  <FileText className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-800">{att.file_name}</p>
                  <p className="text-xs text-slate-500">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                      {att.category.replace(/_/g, ' ')}
                    </span>{' '}
                    · {(att.file_size / 1024).toFixed(1)} KB · {att.uploader?.full_name || 'User'} ·{' '}
                    {format(new Date(att.created_at), 'dd MMM yyyy HH:mm')}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleView(att)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-teal-500 hover:text-teal-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Open
                </button>
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => handleDelete(att)}
                    disabled={deletingId === att.id}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                    title="Delete attachment"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
