import { Button } from "@repo/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@repo/ui/dialog";
import { Input } from "@repo/ui/input";
import { Label } from "@repo/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@repo/ui/select";
import { Loader2, Sparkles } from "lucide-react";
import { useState } from "react";
import { useAppSettingsStore } from "@/stores/use-app-settings-store";

export interface GenerateDeckDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Kick off generation. Resolves when the deck has been created and the agent
   * turn has finished (or failed). The dialog stays open and disabled while it
   * runs so the user sees progress.
   */
  onGenerate: (
    title: string,
    outline: string,
    agentId: string
  ) => Promise<void>;
}

/**
 * Prompt/outline entry point for AI deck generation (U10). The user types a
 * topic or outline, picks an ACP agent, and submits. Generation runs through
 * the existing ACP flow: a new deck is created and opened, and the agent fills
 * it with slides via the slideck_* tools.
 */
export function GenerateDeckDialog({
  open,
  onOpenChange,
  onGenerate,
}: GenerateDeckDialogProps) {
  const [title, setTitle] = useState("");
  const [outline, setOutline] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);

  const acpAgents = useAppSettingsStore((s) => s.acpAgents);
  const acpTextGenAgentId = useAppSettingsStore((s) => s.acpTextGenAgentId);
  const setAcpTextGenAgentId = useAppSettingsStore(
    (s) => s.setAcpTextGenAgentId
  );

  const selectedAgentId = acpTextGenAgentId ?? acpAgents[0]?.id ?? null;
  const canGenerate =
    outline.trim().length > 0 && selectedAgentId !== null && !isGenerating;

  const handleGenerate = async () => {
    if (!(canGenerate && selectedAgentId)) {
      return;
    }
    const deckTitle = title.trim() || "Untitled deck";
    setIsGenerating(true);
    try {
      await onGenerate(deckTitle, outline.trim(), selectedAgentId);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        // Don't let the dialog close mid-generation.
        if (isGenerating) {
          return;
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            Generate deck with AI
          </DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="deck-title">Title (optional)</Label>
            <Input
              id="deck-title"
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Quarterly review"
              value={title}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="deck-outline">Prompt or outline</Label>
            <textarea
              className="min-h-32 w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              id="deck-outline"
              onChange={(e) => setOutline(e.target.value)}
              placeholder="Describe the deck you want, or paste an outline. e.g. A 6-slide intro to our product for new customers: problem, solution, key features, pricing, testimonials, call to action."
              value={outline}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="deck-agent">Agent</Label>
            <Select
              onValueChange={(v) =>
                setAcpTextGenAgentId(v === "none" ? null : v)
              }
              value={selectedAgentId ?? "none"}
            >
              <SelectTrigger className="w-full" id="deck-agent">
                <SelectValue>
                  {acpAgents.find((a) => a.id === selectedAgentId)?.name ??
                    "Select an agent"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {acpAgents.length === 0 ? (
                  <SelectItem disabled value="none">
                    No agents configured — add one in Settings
                  </SelectItem>
                ) : (
                  acpAgents.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="flex justify-end pt-1">
            <Button disabled={!canGenerate} onClick={handleGenerate} size="lg">
              {isGenerating ? (
                <>
                  <Loader2 className="mr-1 size-4 animate-spin" />
                  Generating…
                </>
              ) : (
                <>
                  <Sparkles className="mr-1 size-4" />
                  Generate deck
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
