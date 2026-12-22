import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";

type Question = {
  title: string;
  body?: string;
  action: string;
  tone?: "danger" | "default";
};
type Asked = Question & { answer: (yes: boolean) => void };
let show: (asked: Asked) => void = () => {};

// ask opens the confirmation dialog and resolves to what the person chose.
export const ask = (question: Question) =>
  new Promise<boolean>((answer) => show({ ...question, answer }));

export function ConfirmHost() {
  const [asked, set] = useState<Asked>();
  const [open, setOpen] = useState(false);
  show = (next) => {
    set(next);
    setOpen(true);
  };
  const reply = (yes: boolean) => {
    setOpen(false);
    asked?.answer(yes);
  };
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && reply(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{asked?.title}</AlertDialogTitle>
          <AlertDialogDescription className={asked?.body ? undefined : "sr-only"}>
            {asked?.body ?? asked?.title}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={asked?.tone === "default" ? "default" : "destructive"}
            onClick={() => reply(true)}
          >
            {asked?.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
