"use client";

/**
 * The client's logo, next to "Copy prompt". The prompt tells the AI tool that
 * the logo is attached, so the logo has to be one click away here: it used to
 * be only in the "Copy for AI" menu by the client picker, where nobody looked.
 *
 * Clipboards hold one thing at a time, so it is two pastes: the prompt, then
 * the logo into the same message. After "Copy prompt" this button says so.
 */
import { useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { copyImage } from "@/lib/copy-image";
import { copyToClipboard } from "@/lib/clipboard";
import { logoKind } from "@/lib/prompt-studio/render";

type Status = "" | "copied" | "link" | "failed";

const MESSAGE: Record<Status, string> = {
  "": "Copies the logo picture, to paste into the AI tool after the prompt.",
  copied: "Logo copied. Paste it into the same message as the prompt.",
  link: "The picture could not be copied here, so its link was copied. Open it, save the file and attach it.",
  failed: "Could not copy. Use Open logo, save the file and attach it.",
};

export function LogoCopy({
  logo,
  next = false,
  onCopied,
  onAddLogo,
}: {
  /** The logo link on the client's card ("" when there is none). */
  logo: string;
  /** The prompt was just copied: the logo is the next thing to paste. */
  next?: boolean;
  onCopied?: () => void;
  /** Opens the client's card, to add a logo. */
  onAddLogo?: () => void;
}) {
  const [status, setStatus] = useState<Status>("");
  const url = logo.trim();
  const kind = logoKind(url);

  if (!kind)
    return (
      <p className="text-sm text-muted-foreground">
        No logo on this client’s card, so the AI tool gets none.{" "}
        {onAddLogo && (
          <button type="button" className="font-medium text-primary hover:underline" onClick={onAddLogo}>
            Add a logo
          </button>
        )}
      </p>
    );

  async function copy() {
    const done = (await copyImage(url)) ? "copied" : (await copyToClipboard(url)) ? "link" : "failed";
    setStatus(done);
    if (done !== "failed") onCopied?.();
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {kind === "image" && (
          <>
            <span
              role="img"
              aria-label="Client logo"
              className="h-11 w-11 shrink-0 rounded-md border border-border bg-white bg-contain bg-center bg-no-repeat"
              style={{ backgroundImage: `url(${JSON.stringify(url)})` }}
            />
            <button
              type="button"
              className={`studio-button inline-flex flex-1 items-center justify-center gap-2 ${next ? "primary" : ""}`}
              onClick={() => void copy()}
            >
              {status === "copied" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {status === "copied" ? "Logo copied" : next ? "Next: copy logo" : "Copy logo"}
            </button>
          </>
        )}
        <a href={url} target="_blank" rel="noopener noreferrer" className="studio-button inline-flex items-center gap-2">
          <ExternalLink className="h-4 w-4" /> Open logo
        </a>
      </div>
      <p className="text-xs text-muted-foreground" role="status">
        {kind === "page"
          ? "This logo is a page link, so it cannot be copied as a picture. Open it, save the file and attach it, or upload the file on the client’s card."
          : MESSAGE[status]}
      </p>
    </div>
  );
}
