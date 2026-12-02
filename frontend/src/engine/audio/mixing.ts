// Pure mute/solo/volume logic for the band mixer.
//
// Semantics (chosen for a practice room, documented in the final report):
// - No track soloed: a track is audible unless muted.
// - Any track soloed: only soloed tracks are audible, and SOLO BEATS MUTE: a soloed track is
//   audible even if it is muted. (So soloing the muted ghost track lets the player hear the
//   original part.) Note this differs from Pro Tools/Reaper, where mute wins.
// - Volume is 0..1 on a perceptual curve: gain = volume^2 (about -12 dB at volume 0.5).

export interface MixTrack {
  id: string;
  volume: number;
  muted: boolean;
  solo: boolean;
}

/** Perceptual volume curve; non-finite or out-of-range input is clamped to [0, 1]. */
export function volumeToGain(volume: number): number {
  const v = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
  return v * v;
}

export function isAudible(track: MixTrack, anySolo: boolean): boolean {
  return anySolo ? track.solo : !track.muted;
}

/** Linear gain to apply to each track's GainNode. */
export function effectiveGains(tracks: readonly MixTrack[]): Record<string, number> {
  const anySolo = tracks.some((t) => t.solo);
  const out: Record<string, number> = {};
  for (const t of tracks) out[t.id] = isAudible(t, anySolo) ? volumeToGain(t.volume) : 0;
  return out;
}
