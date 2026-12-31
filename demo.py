"""Launch an isolated demo. Never reads AWS configuration or the real event DB."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import NAMESPACE_URL, uuid5

import uvicorn

from capture import normalize
from server import make_app
from store import MILLIS, Store, now


def seed(db):
    moment = now()
    sample = []
    for day in range(29, -1, -1):
        count = [34, 28, 42, 38, 30, 16, 11][(29 - day) % 7] + (29 - day) // 2
        for i in range(count):
            start = (moment // MILLIS - day) * MILLIS
            elapsed = moment - start if day == 0 else MILLIS
            # Keep the initial journey inside this UTC day, including just after midnight.
            gap = min(45_000, elapsed // 16)
            available = elapsed - 10 * gap
            if not gap:
                continue
            t = start + int(available * (i + 1) / (count + 1))
            person = f"trial-{day:02d}-{i:02d}"
            device = f"browser-{day:02d}-{i:02d}"

            channel = ["search", "direct", "partner", "search", "social", "email"][
                (i + day) % 6
            ]
            plan = ["free", "trial", "pro", "trial"][(i + day) % 4]

            def add(
                name,
                offset,
                who,
                *,
                t=t,
                person=person,
                i=i,
                plan=plan,
                channel=channel,
                **props,
            ):
                sample.append(
                    normalize(
                        {
                            "event": name,
                            "distinct_id": who,
                            "properties": {
                                "synthetic": True,
                                "channel": channel,
                                "plan": plan,
                                "$session_id": person
                                + (
                                    "-return-" + str(offset // MILLIS)
                                    if offset >= MILLIS
                                    else "-first"
                                ),
                                **(
                                    {"account_id": f"team-{i // 3:02d}"}
                                    if who == person
                                    else {}
                                ),
                                **props,
                            },
                            "timestamp": t + offset,
                            "uuid": str(
                                uuid5(
                                    NAMESPACE_URL,
                                    person + "/" + name + "/" + str(offset),
                                )
                            ),
                        },
                        t + offset,
                    )
                )

            add("landing", 0, device, referrer=["search", "direct", "partner"][i % 3])
            if (i * 7 + day) % 10 < 7:
                add("$identify", gap, person, **{"$anon_distinct_id": device})
                add("signup", 2 * gap, person)
                if (i * 5 + day) % 9 < 6:
                    add("connect", 4 * gap, person, client=["chat", "editor"][i % 2])
                    if (i * 17 + day) % 11 < 7:
                        add("run", 6 * gap, person, action="find_document")
                        if (i + day) % 4:
                            add("saved", 9 * gap, person, kind="report")
                        # Repeat sessions make exact-day retention, stickiness
                        # and lifecycle visible without importing customer data.
                        for lag in (1, 2, 3, 4, 5, 6, 7, 14):
                            if day > lag and (
                                i * 13 + day * 7 + lag * 17
                            ) % 23 < 15 - min(lag, 10):
                                add("run", lag * MILLIS, person, action="return_visit")
    db.add(sample)


if __name__ == "__main__":
    with TemporaryDirectory(prefix="event-lake-demo-") as folder:
        db = Store(Path(folder) / "demo.sqlite3")
        seed(db)
        uvicorn.run(
            make_app(db, demo=True),
            host="127.0.0.1",
            port=int(os.getenv("PORT", "8787")),
            access_log=False,
            proxy_headers=False,
        )
