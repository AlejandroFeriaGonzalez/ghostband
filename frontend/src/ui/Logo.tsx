/** GhostBand mark: a ghost whose hem is a waveform. */
export function GhostMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path
        d="M16 3c-6.1 0-10.5 4.6-10.5 10.6V27c0 .8.9 1.2 1.5.7l2-1.7 2.3 2.2 2.3-3.4 2.4 3.4 2.4-3.4 2.3 3.4 2.3-2.2 2 1.7c.6.5 1.5.1 1.5-.7V13.6C26.5 7.6 22.1 3 16 3z"
        fill="currentColor"
        opacity="0.92"
      />
      <circle cx="12.2" cy="13.6" r="1.9" fill="var(--bg, #0b0a10)" />
      <circle cx="19.8" cy="13.6" r="1.9" fill="var(--bg, #0b0a10)" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <GhostMark size={22} className="wordmark-mark" />
      <span>
        Ghost<span className="wordmark-band">Band</span>
      </span>
    </span>
  );
}
