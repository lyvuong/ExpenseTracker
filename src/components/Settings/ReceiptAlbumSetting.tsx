import React, { useState } from 'react';
import { ReceiptText } from 'lucide-react';
import { toAlbumUrl } from '../../utils/receiptPhoto';

interface ReceiptAlbumSettingProps {
  albumUrl: string;
  onSave: (albumUrl: string) => Promise<void>;
}

/** The household's shared Immich album, which "View receipt" links open. */
export const ReceiptAlbumSetting: React.FC<ReceiptAlbumSettingProps> = ({ albumUrl, onSave }) => {
  const [input, setInput] = useState(albumUrl);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const url = input.trim() ? toAlbumUrl(input) : '';
    if (url === undefined) {
      setStatus({ ok: false, message: 'That is not an album address. It looks like https://your-immich/albums/…' });
      return;
    }
    setInput(url);
    try {
      await onSave(url);
      setStatus({ ok: true, message: url ? 'Saved.' : 'Removed. No receipt links will show.' });
    } catch {
      setStatus({ ok: false, message: 'Could not save. Please try again.' });
    }
  };

  return (
    <form onSubmit={handleSave} className="card p-5">
      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
        <ReceiptText className="w-3.5 h-3.5" /> Receipt photos
      </p>
      <p className="text-xs text-slate-500 leading-relaxed mb-4">
        Open your shared Receipts album in Immich and paste its address here, using the one that works away from home.
        Everyone in the household gets a “View receipt” link.
      </p>
      <div className="flex gap-2">
        <input
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder="https://your-immich/albums/…"
          aria-label="Receipts album address"
          inputMode="url"
          className="field"
        />
        <button
          type="submit"
          className="px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold transition-colors whitespace-nowrap"
        >
          Save
        </button>
      </div>
      {status && (
        <p className={`mt-3 text-xs font-semibold rounded-lg px-3 py-2 ${
          status.ok ? 'text-emerald-700 bg-emerald-50' : 'text-red-600 bg-red-50'
        }`}>
          {status.message}
        </p>
      )}
    </form>
  );
};
