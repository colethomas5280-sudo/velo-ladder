"use client";

import Link from "next/link";
import useSWR from "swr";
import type { AthleteProgress } from "@/lib/progressData";
import { fetcher } from "@/lib/fetcher";
import { EMPTY, fmt } from "@/lib/velo";
import { TRACKER_NAMES } from "@/lib/wins";

/** "Since day one": where they started and the best they have reached. */
export default function ProgressReport({ athleteId }: { athleteId: string }) {
  const { data, error } = useSWR<AthleteProgress>(`/api/athletes/${athleteId}/progress`, fetcher);
  const back = (
    <Link href={`/athletes/${athleteId}`} className="name-link">
      ← Back to the tracker
    </Link>
  );
  if (error)
    return (
      <div className="card pad">
        {back}
        <p className="reminder-status warn">Couldn’t load this page. Reload to try again.</p>
      </div>
    );
  if (!data) return <div className="card pad">Loading…</div>;

  return (
    <div className="since">
      {back}
      <div className="eyebrow">Since day one</div>
      <h2>{data.name}</h2>

      <section className="card pad">
        <div className="sec-h">
          <h3>Velocity</h3>
          <span className="sub">mph · start and best</span>
        </div>
        {data.velocity.length ? (
          <div className="scroll-x">
            <table>
              <thead>
                <tr>
                  <th>Ball</th>
                  <th>Starting top</th>
                  <th>Best top</th>
                  <th>Starting average</th>
                  <th>Best average</th>
                </tr>
              </thead>
              <tbody>
                {data.velocity.map((v) => (
                  <tr key={`${v.tracker}-${v.oz}`}>
                    <td>
                      {v.oz} oz {TRACKER_NAMES[v.tracker]}
                    </td>
                    <td className="mono">{fmt(v.startTop)}</td>
                    <td className="mono">{fmt(v.bestTop)}</td>
                    <td className="mono">{v.startAvg == null ? EMPTY : fmt(v.startAvg)}</td>
                    <td className="mono">{v.bestAvg == null ? EMPTY : fmt(v.bestAvg)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="widget-empty">No velocity logged yet.</p>
        )}
      </section>

      {data.weight !== undefined && (
        <section className="card pad">
          <h3>Body weight</h3>
          {data.weight ? (
            <p>
              Started at <b>{data.weight.start.toFixed(1)} lb</b>.{" "}
              {data.weight.now == null ? (
                "No full week of weigh-ins since."
              ) : (
                <>
                  Latest weekly average <b>{data.weight.now.toFixed(1)} lb</b>.
                </>
              )}
            </p>
          ) : (
            <p className="widget-empty">Three weigh-ins within two weeks set the starting weight.</p>
          )}
        </section>
      )}

      <Cleared title="Movement" items={data.cleared} none="No tests cleared yet." />
      <Cleared title="Pitching Inhibitors" items={data.inhibitorsCleared} none="None cleared yet." />

      <section className="card pad">
        <h3>Work put in</h3>
        <p>
          <b>{data.sessions}</b> session{data.sessions === 1 ? "" : "s"} logged ·{" "}
          <b>{data.checkins}</b> check-in{data.checkins === 1 ? "" : "s"}
        </p>
      </section>
    </div>
  );
}

function Cleared({ title, items, none }: { title: string; items: string[]; none: string }) {
  return (
    <section className="card pad">
      <h3>{title}</h3>
      {items.length ? (
        <ul>
          {items.map((i) => (
            <li key={i}>{i} cleared</li>
          ))}
        </ul>
      ) : (
        <p className="widget-empty">{none}</p>
      )}
    </section>
  );
}
