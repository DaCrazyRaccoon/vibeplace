import { Droplets } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A price in droplets: the droplet icon of the balance and the number. Used
 * on buttons and in cost lines in place of a bare number. The icon is
 * decoration: the control it sits in names the price in its label.
 */
export function DropletCost({ amount, className }: { amount: number; className?: string }) {
  return (
    <span data-slot="droplet-cost" className={cn("inline-flex items-center gap-1 whitespace-nowrap tabular-nums", className)}>
      <Droplets className="size-3.5 shrink-0" aria-hidden />
      {amount.toLocaleString()}
    </span>
  );
}
