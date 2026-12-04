/**
 * Simple composed pager on top of the shadcn pagination primitives.
 * For server-paginated lists (moderator tickets, alliance members, audit logs).
 */
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { useT } from "@/i18n";

export interface PagerProps {
  /** 1-based current page */
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export function Pager({ page, totalPages, onPageChange, className }: PagerProps) {
  const t = useT();
  if (totalPages <= 1) return null;
  const clamp = (p: number) => Math.min(totalPages, Math.max(1, p));
  const pages: number[] = [];
  const start = Math.max(1, Math.min(page - 2, totalPages - 4));
  for (let p = start; p <= Math.min(totalPages, start + 4); p++) pages.push(p);

  return (
    <Pagination className={className} aria-label={t("common.page", { page, total: totalPages })}>
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious
            aria-disabled={page <= 1}
            disabled={page <= 1}
            className={page <= 1 ? "pointer-events-none opacity-50" : "cursor-pointer"}
            onClick={() => onPageChange(clamp(page - 1))}
          />
        </PaginationItem>
        {pages.map((p) => (
          <PaginationItem key={p}>
            <PaginationLink
              isActive={p === page}
              className="cursor-pointer"
              onClick={() => onPageChange(p)}
            >
              {p}
            </PaginationLink>
          </PaginationItem>
        ))}
        <PaginationItem>
          <PaginationNext
            aria-disabled={page >= totalPages}
            disabled={page >= totalPages}
            className={page >= totalPages ? "pointer-events-none opacity-50" : "cursor-pointer"}
            onClick={() => onPageChange(clamp(page + 1))}
          />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
