import { Link } from "react-router";
import { MapPinOff } from "lucide-react";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

export default function NotFoundPage() {
  const t = useT();
  return (
    <StatusScreen
      className="min-h-[60dvh] justify-center"
      icon={<MapPinOff className="size-7" aria-hidden />}
      title={t("notFound.title")}
      body={t("notFound.body")}
      action={
        <Button asChild variant="outline">
          <Link to="/">{t("common.backToMap")}</Link>
        </Button>
      }
    />
  );
}
