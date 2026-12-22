import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

// One choice from a list, behind whatever button is passed in.
export function Choose({
  value,
  options,
  onChange,
  more,
  children,
}: {
  value?: string;
  options: { value: string; label: ReactNode; text?: string }[];
  onChange: (value: string) => void;
  more?: { text: string; href: string };
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] w-auto max-w-[min(360px,90vw)] min-w-(--radix-dropdown-menu-trigger-width) rounded-[12px] border border-rule-2 shadow-[0_16px_48px_rgb(0_0_0/.18)] ring-0">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((o) => (
            <DropdownMenuRadioItem
              key={o.value}
              value={o.value}
              textValue={o.text}
              className="rounded-[8px] max-md:min-h-11 pointer-coarse:min-h-11"
            >
              {o.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {more && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild className="rounded-[8px] text-ink-2 max-md:min-h-11 pointer-coarse:min-h-11">
              <a href={more.href}>{more.text}</a>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
