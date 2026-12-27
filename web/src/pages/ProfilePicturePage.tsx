/**
 * `/profile-picture` — view, upload and switch profile pictures.
 * Server contract: GET /me/profile-pictures → ProfilePictureEntry[];
 * POST /me/profile-picture (multipart "image", costs 20 000 droplets,
 * ≤ 2 MB image/*); POST /me/profile-picture/change {pictureId} ({} clears).
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ImagePlus, Paintbrush, Trash2 } from "lucide-react";
import { api, ApiError } from "@/api";
import type { ProfilePictureEntry } from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { LinkNotice, showedLinkRefusal, useSocialNeedsLink } from "@/components/account/social-link";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { PfpEditor } from "@/components/profile/PfpEditor";

const UPLOAD_COST = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;

export default function ProfilePicturePage() {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  const needsLink = useSocialNeedsLink();
  const fileInput = useRef<HTMLInputElement>(null);
  const [pictures, setPictures] = useState<ProfilePictureEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** True while a paid upload runs (set synchronously, unlike `busy`). */
  const uploadingRef = useRef(false);
  /** Editor session: undefined = closed, null = blank canvas, File = import. */
  const [editorFile, setEditorFile] = useState<File | null | undefined>(undefined);
  /** Bumped per editor session so the editor mounts fresh (tool, zoom, paint layer). */
  const [editorSession, setEditorSession] = useState(0);

  const load = () => {
    api
      .getProfilePictures()
      .then((pictures) => {
        setPictures(pictures);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const canAfford = (user?.droplets ?? 0) >= UPLOAD_COST;
  const price = UPLOAD_COST.toLocaleString();

  const openEditor = (file: File | null) => {
    if (file) {
      if (!file.type.startsWith("image/")) {
        toast.error(t("profilePicture.notImage"));
        return;
      }
      if (file.size > MAX_BYTES) {
        toast.error(t("profilePicture.tooLarge"));
        return;
      }
    }
    setEditorSession((n) => n + 1);
    setEditorFile(file);
  };

  /** Called by the editor's confirm — the 32×32 composed PNG. */
  const onUpload = (image: Blob) => {
    // A second confirm before React re-renders with busy=true must not start
    // a second paid upload (audit B-72).
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    setBusy(true);
    api
      .uploadProfilePicture(image)
      .then(async () => {
        toast.success(t("profilePicture.upload.success"));
        setEditorFile(undefined);
        load();
        await refresh();
      })
      .catch((e: unknown) => {
        if (!showedLinkRefusal(e)) toast.error(e instanceof ApiError ? e.message : t("profilePicture.upload.error"));
      })
      .finally(() => {
        uploadingRef.current = false;
        setBusy(false);
      });
  };

  const onSelect = (pictureId: number | null) => {
    setBusy(true);
    api
      .changeProfilePicture(pictureId)
      .then(async () => {
        toast.success(t("profilePicture.change.success"));
        await refresh();
      })
      .catch((e: unknown) => {
        toast.error(e instanceof ApiError ? e.message : t("profilePicture.change.error"));
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("profilePicture.title")}</CardTitle>
          <CardDescription>{t("profilePicture.body", { price })}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="flex items-center gap-4">
            <Avatar className="size-16">
              {user?.picture ? <AvatarImage src={user.picture} alt="" /> : null}
              <AvatarFallback className="bg-primary text-lg text-primary-foreground">
                {(user?.name ?? "?").slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">
                {user?.picture ? t("profilePicture.current") : t("profilePicture.none")}
              </span>
              <span className="text-xs text-text-muted">
                {t("store.balance", { droplets: (user?.droplets ?? 0).toLocaleString() })}
              </span>
            </div>
            {user?.picture ? (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                disabled={busy}
                onClick={() => onSelect(null)}
              >
                <Trash2 className="mr-1.5 size-4" aria-hidden />
                {t("profilePicture.remove")}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) openEditor(file);
                e.target.value = "";
              }}
            />
            {needsLink ? (
              <LinkNotice text="linking.social.picture" />
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy || !canAfford}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImagePlus className="mr-2 size-4" aria-hidden />
                  {t("profilePicture.upload", { price })}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !canAfford}
                  onClick={() => openEditor(null)}
                >
                  <Paintbrush className="mr-2 size-4" aria-hidden />
                  {t("pfp.drawNew")}
                </Button>
              </div>
            )}
            {!canAfford && !needsLink ? (
              <p className="text-xs text-text-muted">{t("profilePicture.notEnough", { price })}</p>
            ) : null}
          </div>

          {failed ? (
            <ErrorState onRetry={load} />
          ) : pictures === null ? (
            <LoadingState />
          ) : pictures.length === 0 ? (
            <EmptyState title={t("profilePicture.empty")} />
          ) : (
            <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
              {pictures.map((picture) => {
                const inUse = user?.picture != null && user.picture === picture.url;
                return (
                  <li key={picture.id} className="flex flex-col items-center gap-2">
                    <img
                      src={picture.url}
                      alt=""
                      className="size-20 rounded-full border border-border object-cover"
                    />
                    <Button
                      variant={inUse ? "secondary" : "outline"}
                      size="sm"
                      disabled={busy || inUse}
                      onClick={() => onSelect(picture.id)}
                    >
                      {inUse ? t("profilePicture.inUse") : t("profilePicture.use")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
      <PfpEditor
        key={editorSession}
        open={editorFile !== undefined}
        file={editorFile ?? null}
        price={price}
        busy={busy}
        onCancel={() => setEditorFile(undefined)}
        onConfirm={onUpload}
      />
    </div>
  );
}
