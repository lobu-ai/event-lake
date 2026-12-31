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
            available = (moment - start if day == 0 else MILLIS) - 700
            if available <= 0:
                continue
            t = start + int(available * (i + 1) / (count + 1))
            person = f"trial-{day:02d}-{i:02d}"
            device = f"browser-{day:02d}-{i:02d}"

            def add(name, offset, who, *, t=t, person=person, i=i, **props):
                sample.append(
                    normalize(
                        {
                            "event": name,
                            "distinct_id": who,
                            "properties": {
                                "synthetic": True,
                                "$session_id": person
                                + ("-return" if offset >= MILLIS else "-first"),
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
                add("$identify", 100, person, **{"$anon_distinct_id": device})
                add("signup", 200, person, plan="trial")
                if (i * 5 + day) % 9 < 6:
                    add("connect", 300, person, client=["chat", "editor"][i % 2])
                    if (i * 17 + day) % 11 < 7:
                        add("run", 400, person, action="find_document")
                        if (i + day) % 4:
                            add("saved", 500, person, kind="report")
                        if day >= 8 and (3 * i + day) % 5 < 2:
                            add("run", 7 * MILLIS, person, action="return_visit")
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
