import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { SlideRuntime } from "@/components/slides/SlideRuntime";
import type { Slide } from "@/lib/deck/types";
import { logger } from "@/lib/logger";

export interface PresentModeProps {
  /** Slides to present, in deck order. */
  slides: Slide[];
  /** Deck theme id, threaded into each SlideRuntime exactly like the editor. */
  themeId: string;
  /** Index to start the slideshow on (clamped into range; defaults to 0). */
  initialIndex?: number;
  /** Called when the user exits the slideshow (ESC or the close button). */
  onExit: () => void;
}

/** Format an elapsed millisecond duration as H:MM:SS or M:SS. */
function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${minutes}:${pad(seconds)}`;
}

/**
 * Fullscreen, read-only slideshow with an optional presenter view.
 *
 * Slides render via SlideRuntime (no editor chrome, no capture, no inspect), so
 * what the audience sees matches the editor preview. Navigation is by keyboard
 * (arrows / space / PageUp / PageDown), by clicking the left/right halves of the
 * slide, and ESC exits. The presenter view adds the next slide, the current
 * slide's speaker notes, and an elapsed timer.
 *
 * This unit holds no persistent data: index, timer, and the presenter toggle are
 * transient React state, so the data-versioning contract does not apply here.
 *
 * Keyboard focus note: the slide renders inside a cross-origin Sandpack iframe,
 * which would steal focus (and swallow key events) on click. A transparent
 * host-level click layer sits ABOVE the iframe so clicks never reach it, and the
 * overlay container is focused on mount so window keydown handlers always fire.
 */
export function PresentMode({
  slides,
  themeId,
  initialIndex = 0,
  onExit,
}: PresentModeProps) {
  const slideCount = slides.length;
  const clampedInitial = Math.min(
    Math.max(initialIndex, 0),
    Math.max(slideCount - 1, 0)
  );
  const [index, setIndex] = useState(clampedInitial);
  const [presenterView, setPresenterView] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const startTimeRef = useRef<number>(Date.now());

  const goNext = useCallback(() => {
    setIndex((current) => Math.min(current + 1, slideCount - 1));
  }, [slideCount]);

  const goPrev = useCallback(() => {
    setIndex((current) => Math.max(current - 1, 0));
  }, []);

  // Enter native fullscreen on mount; restore on unmount. Kept symmetric so the
  // window is never left fullscreen after the slideshow closes.
  useEffect(() => {
    const win = getCurrentWindow();
    void win.setFullscreen(true).catch((error) => {
      logger.error({ err: error }, "[PresentMode] Failed to enter fullscreen");
    });
    return () => {
      void win.setFullscreen(false).catch((error) => {
        logger.error({ err: error }, "[PresentMode] Failed to exit fullscreen");
      });
    };
  }, []);

  // Focus the overlay so window keydown handlers fire even though the slide
  // iframe is on screen (clicks are intercepted by the click layer above it).
  useEffect(() => {
    containerRef.current?.focus();
  }, []);

  // Elapsed presentation timer. Driven from a fixed start time so it stays
  // accurate even if an interval tick is delayed.
  useEffect(() => {
    const id = setInterval(() => {
      setElapsedMs(Date.now() - startTimeRef.current);
    }, 1000);
    return () => {
      clearInterval(id);
    };
  }, []);

  // Keyboard navigation. Listens on window so it is not affected by which host
  // element currently holds focus; the slide iframe never receives focus.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      switch (event.key) {
        case "ArrowRight":
        case "ArrowDown":
        case "PageDown":
        case " ":
          event.preventDefault();
          goNext();
          break;
        case "ArrowLeft":
        case "ArrowUp":
        case "PageUp":
          event.preventDefault();
          goPrev();
          break;
        case "Escape":
          event.preventDefault();
          onExit();
          break;
        case "p":
        case "P":
          event.preventDefault();
          setPresenterView((v) => !v);
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [goNext, goPrev, onExit]);

  if (slideCount === 0) {
    return null;
  }

  const currentSlide = slides[index];
  const nextSlide = index + 1 < slideCount ? slides[index + 1] : null;
  const currentNotes = currentSlide.notes?.trim() ?? "";

  return (
    <div
      className="fixed inset-0 z-[1200] flex flex-col bg-black outline-none"
      ref={containerRef}
      tabIndex={-1}
    >
      <PresentToolbar
        elapsedLabel={formatElapsed(elapsedMs)}
        index={index}
        onExit={onExit}
        onNext={goNext}
        onPrev={goPrev}
        onTogglePresenter={() => setPresenterView((v) => !v)}
        presenterView={presenterView}
        slideCount={slideCount}
      />
      {presenterView ? (
        <PresenterLayout
          currentSlide={currentSlide}
          elapsedLabel={formatElapsed(elapsedMs)}
          nextSlide={nextSlide}
          notes={currentNotes}
          onNext={goNext}
          onPrev={goPrev}
          themeId={themeId}
        />
      ) : (
        <div className="relative min-h-0 flex-1">
          <SlideStage
            onNext={goNext}
            onPrev={goPrev}
            slide={currentSlide}
            themeId={themeId}
          />
        </div>
      )}
    </div>
  );
}

interface SlideStageProps {
  slide: Slide;
  themeId: string;
  onPrev: () => void;
  onNext: () => void;
}

/**
 * One slide rendered read-only via SlideRuntime, with a transparent click layer
 * on top: the left half navigates back, the right half navigates forward. The
 * layer also prevents clicks from reaching (and focusing) the cross-origin
 * iframe, which would otherwise swallow keyboard events.
 */
function SlideStage({ slide, themeId, onPrev, onNext }: SlideStageProps) {
  return (
    <div className="relative h-full w-full">
      <SlideRuntime
        code={slide.source}
        key={slide.id}
        source="tsx"
        themeId={themeId}
      />
      <div className="absolute inset-0 flex">
        <button
          aria-label="Previous slide"
          className="h-full w-1/2 cursor-default border-0 bg-transparent p-0"
          onClick={(e) => {
            e.currentTarget.blur();
            onPrev();
          }}
          type="button"
        />
        <button
          aria-label="Next slide"
          className="h-full w-1/2 cursor-default border-0 bg-transparent p-0"
          onClick={(e) => {
            e.currentTarget.blur();
            onNext();
          }}
          type="button"
        />
      </div>
    </div>
  );
}

interface PresenterLayoutProps {
  currentSlide: Slide;
  nextSlide: Slide | null;
  notes: string;
  themeId: string;
  elapsedLabel: string;
  onPrev: () => void;
  onNext: () => void;
}

/**
 * Presenter view: the large current slide alongside a preview of the next slide,
 * the current slide's speaker notes, and the elapsed timer. Only the current and
 * next slides are mounted (two Sandpack bundles) so forward navigation is
 * instant without mounting the whole deck.
 */
function PresenterLayout({
  currentSlide,
  nextSlide,
  notes,
  themeId,
  elapsedLabel,
  onPrev,
  onNext,
}: PresenterLayoutProps) {
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-[2] flex-col border-white/10 border-r">
        <div className="px-4 py-2 font-medium text-white/60 text-xs uppercase tracking-wide">
          Current
        </div>
        <div className="relative min-h-0 flex-1">
          <SlideStage
            onNext={onNext}
            onPrev={onPrev}
            slide={currentSlide}
            themeId={themeId}
          />
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col border-white/10 border-b">
          <div className="px-4 py-2 font-medium text-white/60 text-xs uppercase tracking-wide">
            Next
          </div>
          <div className="relative min-h-0 flex-1">
            {nextSlide ? (
              <>
                <SlideRuntime
                  code={nextSlide.source}
                  key={nextSlide.id}
                  source="tsx"
                  themeId={themeId}
                />
                {/* Transparent shield so clicks on the preview never focus the
                    cross-origin iframe and kill window keyboard nav. */}
                <div className="absolute inset-0" />
              </>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-white/40">
                End of deck
              </div>
            )}
          </div>
        </div>
        <div className="flex h-1/2 min-h-0 flex-col">
          <div className="flex items-center justify-between px-4 py-2">
            <span className="font-medium text-white/60 text-xs uppercase tracking-wide">
              Speaker notes
            </span>
            <span className="font-mono text-sm text-white/80">
              {elapsedLabel}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap px-4 pb-4 text-sm text-white/90">
            {notes.length > 0 ? (
              notes
            ) : (
              <span className="text-white/40">No notes for this slide.</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface PresentToolbarProps {
  index: number;
  slideCount: number;
  presenterView: boolean;
  elapsedLabel: string;
  onPrev: () => void;
  onNext: () => void;
  onTogglePresenter: () => void;
  onExit: () => void;
}

/**
 * Slim top bar with the slide position, elapsed time, presenter-view toggle, and
 * an explicit exit. Navigation lives here too so a mouse-only user is never
 * stuck on the first slide.
 */
function PresentToolbar({
  index,
  slideCount,
  presenterView,
  elapsedLabel,
  onPrev,
  onNext,
  onTogglePresenter,
  onExit,
}: PresentToolbarProps) {
  const atStart = index === 0;
  const atEnd = index === slideCount - 1;
  return (
    <div className="flex shrink-0 items-center gap-3 bg-black/80 px-4 py-2 text-white">
      <span className="font-mono text-sm text-white/80">
        {index + 1} / {slideCount}
      </span>
      <span className="font-mono text-sm text-white/60">{elapsedLabel}</span>
      <div className="ml-auto flex items-center gap-2">
        <button
          className="rounded-md border border-white/20 px-3 py-1 text-sm disabled:opacity-40"
          disabled={atStart}
          onClick={onPrev}
          type="button"
        >
          Prev
        </button>
        <button
          className="rounded-md border border-white/20 px-3 py-1 text-sm disabled:opacity-40"
          disabled={atEnd}
          onClick={onNext}
          type="button"
        >
          Next
        </button>
        <button
          aria-pressed={presenterView}
          className={`rounded-md border px-3 py-1 text-sm ${
            presenterView ? "border-white/60 bg-white/10" : "border-white/20"
          }`}
          onClick={onTogglePresenter}
          type="button"
        >
          Presenter
        </button>
        <button
          className="rounded-md border border-white/20 px-3 py-1 text-sm"
          onClick={onExit}
          type="button"
        >
          Exit
        </button>
      </div>
    </div>
  );
}
