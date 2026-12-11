/**
 * The fields every event has, new or running: title, end, droplets, template
 * code, description and the cooldown boost. The new-event form and the edit
 * form both show these, so the two read as one form.
 */
import { Zap } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DEFAULT_EVENT_COOLDOWN_S } from "@/lib/event-cooldown";
import { useT } from "@/i18n";

export interface EventBasicsValue {
  title: string;
  message: string;
  /** The value of a datetime-local input. */
  endsAt: string;
  reward: string;
  templateCode: string;
  lowerCooldown: boolean;
  /** Seconds, as typed. */
  cooldown: string;
}

export const emptyBasics = (): EventBasicsValue => ({
  title: "",
  message: "",
  endsAt: "",
  reward: "",
  templateCode: "",
  lowerCooldown: false,
  cooldown: String(DEFAULT_EVENT_COOLDOWN_S),
});

export function EventBasics({
  idPrefix,
  value,
  onChange,
  rewardLabel,
  showCode,
}: {
  /** "event" for a new event, "edit-event" for a running one. */
  idPrefix: string;
  value: EventBasicsValue;
  onChange: (patch: Partial<EventBasicsValue>) => void;
  /** Null for the types without a droplet amount of their own. */
  rewardLabel: string | null;
  showCode: boolean;
}) {
  const t = useT();
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-title`}>{t("common.titleField")}</Label>
          <Input
            id={`${idPrefix}-title`}
            className="max-sm:h-11"
            maxLength={120}
            value={value.title}
            onChange={(e) => onChange({ title: e.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-ends`}>{t("admin.events.field.endsAt")}</Label>
          <Input
            id={`${idPrefix}-ends`}
            type="datetime-local"
            className="max-sm:h-11"
            value={value.endsAt}
            onChange={(e) => onChange({ endsAt: e.target.value })}
          />
        </div>
        {rewardLabel !== null ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}-reward`}>{rewardLabel}</Label>
            <Input
              id={`${idPrefix}-reward`}
              className="max-sm:h-11"
              inputMode="numeric"
              placeholder="100000"
              value={value.reward}
              onChange={(e) => onChange({ reward: e.target.value })}
            />
          </div>
        ) : null}
        {showCode ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}-template`}>{t("admin.events.field.template")}</Label>
            <Input
              id={`${idPrefix}-template`}
              className="max-sm:h-11"
              placeholder="ABC123XYZ0"
              value={value.templateCode}
              onChange={(e) => onChange({ templateCode: e.target.value })}
            />
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${idPrefix}-message`}>{t("admin.events.field.message")}</Label>
        <Textarea
          id={`${idPrefix}-message`}
          rows={2}
          maxLength={4000}
          value={value.message}
          onChange={(e) => onChange({ message: e.target.value })}
        />
      </div>
      {/* The kit checkbox, as on the sign-up page (audit R-72). */}
      <div className="flex min-h-6 w-fit items-center gap-2 max-sm:min-h-11">
        <Checkbox
          id={`${idPrefix}-lower-cooldown`}
          checked={value.lowerCooldown}
          onCheckedChange={(checked) => onChange({ lowerCooldown: checked === true })}
        />
        <Label
          htmlFor={`${idPrefix}-lower-cooldown`}
          className="flex cursor-pointer items-center gap-2 font-normal leading-snug max-sm:min-h-11"
        >
          <Zap className="size-4 shrink-0 text-warning" aria-hidden />
          {t("admin.events.field.lowerCooldown")}
        </Label>
      </div>
      {value.lowerCooldown ? (
        <div className="flex flex-col gap-1.5 sm:max-w-48">
          <Label htmlFor={`${idPrefix}-cooldown-seconds`}>{t("admin.events.field.cooldownSeconds")}</Label>
          <Input
            id={`${idPrefix}-cooldown-seconds`}
            className="max-sm:h-11"
            inputMode="numeric"
            placeholder={String(DEFAULT_EVENT_COOLDOWN_S)}
            value={value.cooldown}
            onChange={(e) => onChange({ cooldown: e.target.value })}
          />
        </div>
      ) : null}
    </>
  );
}
