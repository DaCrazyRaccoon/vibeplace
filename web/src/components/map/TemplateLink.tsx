/**
 * Template links: `/?lat&lng&zoom&template=CODE` opens the map at a shared
 * template and shows its import preview (the template tool's own dialog, as
 * for an event's template). The code leaves the URL at once, so a reload or
 * a copied map link does not open the dialog again. No visual output.
 */
import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import { importTemplateCode } from "./template-tool";

/** Share codes are 10 letters or digits. */
const SHARE_CODE = /^[A-Za-z0-9]{10}$/;

export function TemplateLink() {
  const [searchParams, setSearchParams] = useSearchParams();
  const opened = useRef<string | null>(null);
  const code = searchParams.get("template");

  useEffect(() => {
    if (code == null) return;
    setSearchParams(
      (previous) => {
        const params = new URLSearchParams(previous);
        params.delete("template");
        return params;
      },
      { replace: true },
    );
    if (!SHARE_CODE.test(code) || opened.current === code) return;
    opened.current = code;
    void importTemplateCode(code).catch(() => {});
  }, [code, setSearchParams]);

  return null;
}
