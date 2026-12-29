import React from 'react';
import { ExternalLink } from 'lucide-react';

/** Opens in a new tab, so a half-filled review stays where it is. Nothing without an address. */
export const ReceiptPhotoLink: React.FC<{ url?: string }> = ({ url }) => url ? (
  <a
    href={url}
    target="_blank"
    rel="noopener noreferrer"
    className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline"
  >
    View receipt <ExternalLink className="w-3 h-3" />
  </a>
) : null;
