import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Puzzle as PuzzleIcon, Sparkles } from 'lucide-react';
import { playPuzzleDropThud } from '../services/sound';

export interface SealedPuzzleCeremony {
  id: string;
  topicTitle: string;
  bookTitle: string;
  puzzleCount?: number;
}

interface PuzzleDropSealOverlayProps {
  ceremony: SealedPuzzleCeremony | null;
  onDone: () => void;
}

/**
 * Heavy ceramic puzzle-piece drop-in ceremony triggered the instant
 * a conversation is sealed into a Puzzle:
 * Gravity drop -> socket slam -> damped recoil + expanding matcha halo + ceramic thud.
 */
export function PuzzleDropSealOverlay({
  ceremony,
  onDone,
}: PuzzleDropSealOverlayProps) {
  useEffect(() => {
    if (!ceremony) return;
    // Play heavy ceramic drop thud right as the tile hits the socket (~140ms into spring)
    const thudTimer = window.setTimeout(() => {
      playPuzzleDropThud(ceremony.puzzleCount ?? 3);
    }, 140);
    const doneTimer = window.setTimeout(() => {
      onDone();
    }, 2400);
    return () => {
      window.clearTimeout(thudTimer);
      window.clearTimeout(doneTimer);
    };
  }, [ceremony, onDone]);

  return (
    <AnimatePresence>
      {ceremony && (
        <motion.div
          key={ceremony.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, y: -12, scale: 0.96 }}
          transition={{ duration: 0.28 }}
          className="pointer-events-none fixed inset-x-0 top-16 sm:top-20 z-[70] flex justify-center px-4"
          style={{ marginTop: 'var(--safe-top)' }}
        >
          {/* Recessed Ceramic Socket Shell */}
          <motion.div
            initial={{ scale: 0.96 }}
            animate={{ scale: [0.96, 1.025, 0.992, 1] }}
            transition={{ delay: 0.14, duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
            className="bezel-tray relative rounded-[26px] max-w-sm w-full"
          >
            {/* Expanding Lock-in Halo Ring */}
            <motion.div
              initial={{ scale: 0.72, opacity: 0 }}
              animate={{ scale: [0.72, 1.18, 1.32], opacity: [0, 0.65, 0] }}
              transition={{ delay: 0.14, duration: 0.72, ease: 'easeOut' }}
              className="pointer-events-none absolute -inset-2 rounded-[32px] border-2"
              style={{ borderColor: 'var(--tint-matcha)' }}
            />

            {/* Dropping Heavy Ceramic Puzzle Tile */}
            <motion.div
              initial={{ y: -110, scale: 1.16, rotate: -5, opacity: 0 }}
              animate={{ y: 0, scale: 1, rotate: 0, opacity: 1 }}
              transition={{
                type: 'spring',
                stiffness: 460,
                damping: 22,
                mass: 1.25,
              }}
              className="bezel-core relative rounded-[18px] px-4 py-3.5 flex items-center gap-3.5 overflow-hidden"
              style={{
                boxShadow:
                  '0 14px 32px -10px rgba(24, 24, 27, 0.22), inset 0 1px 0 rgba(255,255,255,0.85)',
              }}
            >
              <div className="epilogue-sheen-sweep" />
              <div
                className="w-11 h-11 rounded-[14px] shrink-0 flex items-center justify-center relative"
                style={{
                  backgroundColor: 'var(--tint-matcha-soft)',
                  color: 'var(--tint-matcha-ink)',
                }}
              >
                <PuzzleIcon className="w-5 h-5" />
                <Sparkles
                  className="w-3 h-3 absolute -top-1 -right-1"
                  style={{ color: 'var(--tint-matcha)' }}
                />
              </div>

              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider" style={{ color: 'var(--tint-matcha-ink)' }}>
                  <span>PUZZLE LOCKED IN</span>
                  {ceremony.puzzleCount ? (
                    <span>· 第 {ceremony.puzzleCount} 块入槽</span>
                  ) : null}
                </div>
                <div className="text-xs sm:text-sm font-semibold truncate">
                  {ceremony.topicTitle}
                </div>
                <div
                  className="text-[11px] truncate"
                  style={{ color: 'var(--text-muted)' }}
                >
                  《{ceremony.bookTitle}》 · 已封存并开启新话题
                </div>
              </div>
            </motion.div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
