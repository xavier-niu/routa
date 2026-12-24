import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

// Names what is only an icon. Focus shows it for the keyboard alone, not when a
// click or a closing menu leaves focus behind.
export function Hint({
  text,
  side = "right",
  children,
}: {
  text: string | false;
  side?: "right" | "top";
  children: ReactNode;
}) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger
        asChild
        onFocus={(e) => {
          if (!e.target.matches(":focus-visible")) e.preventDefault();
        }}
      >
        <div>{children}</div>
      </TooltipTrigger>
      {text && <TooltipContent side={side}>{text}</TooltipContent>}
    </Tooltip>
  );
}
