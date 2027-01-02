import Link from "next/link";
import { Bell } from "lucide-react";
import { profileWatchAction } from "@/lib/profileWatchAction";

export default function WatchExtension(props: Parameters<typeof profileWatchAction>[0]) {
  const action = profileWatchAction(props);
  return <Link href={action.href} prefetch={false}>
    <Bell aria-hidden="true" /> {action.label}
  </Link>;
}
