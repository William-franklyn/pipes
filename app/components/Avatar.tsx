import { person } from "../../lib/people";

export function Avatar({ name, size = 32, live }: { name: string | null; size?: number; live?: boolean }) {
  const p = person(name);
  return (
    <span className="avatar" style={{ width: size, height: size, ["--c" as string]: p.color, fontSize: size * 0.38 }} aria-hidden>
      {p.initials}
      {live !== undefined && <i className={live ? "led on" : "led"} />}
    </span>
  );
}
