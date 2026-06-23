import { Compass } from "lucide-react";
import { EmptyState } from "@/components/gallery/EmptyState";

interface ExplorePageProps {
  onRemix: (thumbnailUrl: string, title: string) => void;
  onClose: () => void;
  onSettings: () => void;
}

// Placeholder page. Template browsing for slide decks will live here in a
// future update.
export function ExplorePage(_props: ExplorePageProps) {
  return (
    <div
      className="relative mx-1 mb-1 flex flex-1 flex-col overflow-hidden rounded-xl border-2 border-border bg-background"
      data-dialog-container="active"
    >
      <EmptyState
        description="Browse and remix templates here. This is coming soon."
        icon={<Compass className="size-10" />}
        title="Template browsing coming soon"
      />
    </div>
  );
}
