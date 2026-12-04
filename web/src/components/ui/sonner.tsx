import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useResolvedThemeOptional } from "@/lib/theme-context"

// Toasts follow the in-app Light/Dark choice, not only the OS setting
// (audit L-27). Outside the ThemeProvider they fall back to the OS setting.
const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useResolvedThemeOptional() ?? "system"
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      // The colours come from the one caller (App.tsx `style`): the kit
      // default here was always replaced by it (audit L-27).
      {...props}
    />
  )
}

export { Toaster }
