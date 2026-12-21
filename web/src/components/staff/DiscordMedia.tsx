/** Files, stickers and link previews of a Discord message, from the copies on this site. */
import { Download, FileQuestion } from "lucide-react";
import { useState } from "react";
import { api } from "@/api";
import type { DiscordEmbed, DiscordFile } from "@/api/types";
import { DiscordText, Spoiler } from "@/components/staff/DiscordText";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

const IMAGE = /^image\/(?:png|jpe?g|gif|webp|avif|apng)$/;
const VIDEO = /^video\/(?:mp4|webm|quicktime)$/;
const AUDIO = /^audio\//;

function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function FileBody({ file, gif }: { file: DiscordFile; gif: boolean }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  const src = api.discordFileUrl(file.key);
  const box = "max-h-72 max-w-full rounded-lg";
  if (file.state !== "ok") {
    return (
      <p className="flex items-center gap-1.5 text-xs text-text-muted [overflow-wrap:anywhere]">
        <FileQuestion className="size-4 shrink-0" aria-hidden />
        {t(file.state === "large" ? "discordTickets.file.large" : "discordTickets.file.missing", { name: file.name })}
      </p>
    );
  }
  if (!broken && IMAGE.test(file.type)) {
    const image = <img src={src} alt={file.name} loading="lazy" onError={() => setBroken(true)} className={cn(file.sticker ? "size-32 object-contain" : box)} />;
    return file.sticker ? image : <a href={src} target="_blank" rel="noopener noreferrer" className="self-start">{image}</a>;
  }
  if (!broken && VIDEO.test(file.type)) {
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    return <video src={src} aria-label={file.name} controls={!gif || still} autoPlay={gif && !still} loop={gif} muted={gif} playsInline preload="metadata" onError={() => setBroken(true)} className={cn(box, "self-start")} />;
  }
  if (!broken && AUDIO.test(file.type)) {
    return <audio src={src} aria-label={file.name} controls preload="metadata" onError={() => setBroken(true)} className="w-full max-w-sm" />;
  }
  return (
    <a href={src} download={file.name} className="flex items-center gap-1.5 self-start text-link underline-offset-4 [overflow-wrap:anywhere] hover:underline max-sm:min-h-11">
      <Download className="size-4 shrink-0" aria-hidden />
      <span>
        {file.name}
        {file.size > 0 ? <span className="text-text-muted"> {fileSize(file.size)}</span> : null}
      </span>
    </a>
  );
}

export function DiscordFileView({ file, gif = false }: { file: DiscordFile; gif?: boolean }) {
  const body = <FileBody file={file} gif={gif} />;
  return file.spoiler ? <Spoiler block>{body}</Spoiler> : body;
}

export function DiscordEmbedView({ embed }: { embed: DiscordEmbed }) {
  if (embed.gif && embed.file) return <DiscordFileView file={embed.file} gif />;
  const link = embed.url && /^https?:\/\//.test(embed.url) ? embed.url : null;
  return (
    <div className="flex flex-col gap-1 border-l-2 border-border pl-3">
      {embed.title ? (
        link ? (
          <a href={link} target="_blank" rel="noopener noreferrer" className="font-medium text-link underline-offset-4 [overflow-wrap:anywhere] hover:underline">
            {embed.title}
          </a>
        ) : (
          <DiscordText text={embed.title} className="font-medium" />
        )
      ) : null}
      {embed.description ? <DiscordText text={embed.description} /> : null}
      {embed.fields.length > 0 ? (
        <dl className="flex flex-col gap-1">
          {embed.fields.map((field, index) => (
            <div key={index}>
              <dt className="text-xs text-text-muted">{field.name}</dt>
              <dd>
                <DiscordText text={field.value} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {embed.file ? <DiscordFileView file={embed.file} /> : null}
      {embed.footer ? <p className="text-xs text-text-muted [overflow-wrap:anywhere]">{embed.footer}</p> : null}
    </div>
  );
}
