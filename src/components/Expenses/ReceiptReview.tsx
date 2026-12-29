import React from 'react';
import { ReceiptText, Trash2 } from 'lucide-react';
import type { ReceiptDraft } from '../../types';
import { parseReceipt } from '../../utils/receiptParser';
import { formatMoney } from '../../utils/transactions';
import { receiptPhotoUrl } from '../../utils/receiptPhoto';
import { ReceiptPhotoLink } from './ReceiptPhotoLink';

interface ReceiptReviewProps {
  drafts: ReceiptDraft[];
  /** Duplicate warnings by draft ID. */
  warnings: Map<string, string>;
  onReview: (draft: ReceiptDraft) => void;
  onDismiss: (draft: ReceiptDraft) => void;
  albumUrl: string;
}

/** Receipts sent in from home that nobody has saved or dismissed yet. */
export const ReceiptReview: React.FC<ReceiptReviewProps> = ({ drafts, warnings, onReview, onDismiss, albumUrl }) => {
  if (drafts.length === 0) return null;

  return (
    <section className="mb-4 rounded-2xl border border-indigo-200 bg-white p-3 sm:p-4" aria-label="Receipts to review">
      <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <ReceiptText className="w-4 h-4 text-indigo-600" />
        To review ({drafts.length})
      </h2>
      <ul className="mt-2 max-h-72 overflow-y-auto divide-y divide-slate-100">
        {drafts.map(draft => {
          const receipt = parseReceipt(draft.text);
          const local = draft.photo?.takenLocal?.slice(0, 10);
          const taken = new Date(local ? `${local}T00:00:00` : draft.takenAt).toLocaleDateString();
          return (
            <li key={draft.id} className="flex items-center gap-2 py-2">
              <div className="flex-1 min-w-0 text-xs">
                <p className="font-semibold text-slate-900 truncate">
                  {draft.error ? 'Could not be read' : receipt.vendor || 'Unknown vendor'}
                  {receipt.total ? ` · ${formatMoney(receipt.total)}` : ''}
                </p>
                <p className="text-slate-500">{draft.member} · photo {taken}{draft.photo?.city ? ` in ${draft.photo.city}` : ''}</p>
                <ReceiptPhotoLink url={receiptPhotoUrl(albumUrl, draft.id)} />
                {warnings.has(draft.id) && <p className="text-amber-700">{warnings.get(draft.id)}</p>}
              </div>
              <button type="button" onClick={() => onReview(draft)} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700">
                Review
              </button>
              <button type="button" onClick={() => onDismiss(draft)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-rose-600" aria-label="Dismiss receipt">
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
