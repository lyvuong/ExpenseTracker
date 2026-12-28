import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScanLine, Loader2 } from 'lucide-react';
import { readReceiptText } from '../../utils/receiptOcr';

interface ReceiptScannerProps {
  /** Receives the raw text; returns a sentence describing what was filled in. */
  onText: (text: string) => string;
}

/** Pick, photograph, drop or paste a receipt image. */
export const ReceiptScanner: React.FC<ReceiptScannerProps> = ({ onText }) => {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const scan = useCallback(async (file: File) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage('');
    try {
      const text = await readReceiptText(file);
      // The form may have been closed while the image was being read.
      if (mountedRef.current) setMessage(onTextRef.current(text));
    } catch (err) {
      console.warn('[Receipt] Scan failed:', err);
      if (mountedRef.current) {
        setMessage(navigator.onLine
          ? 'Could not read that image. Try a JPG or PNG photo.'
          : 'Could not load the receipt reader. Connect to the internet and try again.');
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const handlePaste = (e: ClipboardEvent) => {
      const file = Array.from(e.clipboardData?.files || []).find(f => f.type.startsWith('image/'));
      if (!file) return; // leave ordinary text pastes alone
      e.preventDefault();
      scan(file);
    };
    window.addEventListener('paste', handlePaste);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('paste', handlePaste);
    };
  }, [scan]);

  return (
    <div
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) scan(file);
      }}
      className="rounded-xl border border-dashed border-indigo-300 bg-indigo-50/50 p-2.5 space-y-1"
    >
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-[11px] font-bold hover:bg-indigo-700 disabled:opacity-60"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanLine className="w-3.5 h-3.5" />}
          {busy ? 'Reading receipt…' : 'Scan receipt'}
        </button>
        <span className="text-[11px] text-slate-500">or paste / drop a picture here. It stays on your device.</span>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = ''; // allow picking the same photo again
          if (file) scan(file);
        }}
      />
      {message && <p role="status" className="text-[11px] font-semibold text-indigo-900">{message}</p>}
    </div>
  );
};
