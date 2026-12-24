"""Draw the live page's map: `python make_map.py <Natural Earth admin-1 shapefile> <geography.ts>`.

Run by hand when the view changes, and commit the result. It needs pyshp and shapely, and Natural
Earth's public domain 1:10m states and provinces, version 5.1.1.

The map is what a camera south of Tasmania would see, looking north and down at the globe. The
tilt brings the crowded south closer and lets a tall market fit a wide screen.
"""

from __future__ import annotations

import math
import sys
from itertools import pairwise

import shapefile
import shapely
from shapely.geometry import LineString, MultiPolygon, box, shape

# Where the camera looks, how far away it is in Earth radii, and how far it leans from overhead.
LOOK = (145.2, -32.6)
DISTANCE = 0.8
LEAN = math.radians(50)
# The picture is SIZE units, and LOOK falls at CENTRE. The land and the grid run on past its edges,
# as far as a wide screen shows.
SCALE = 1500
SIZE = (700, 580)
CENTRE = (452, 256)
FRAME = (-1500, -60, 1500, 640)
# How high a link's arc rises, in Earth radii. It only has to clear the ground.
RISE = 0.02

STATES = {
    "NSW1": ("New South Wales", "Australian Capital Territory", "Jervis Bay Territory"),
    "QLD1": ("Queensland",),
    "SA1": ("South Australia",),
    "TAS1": ("Tasmania",),
    "VIC1": ("Victoria",),
    "OTHERS": ("Western Australia", "Northern Territory"),
}
# Where each region's label sits.
LABELS = {
    "NSW1": (146.6, -32.3),
    "QLD1": (145.0, -24.2),
    "SA1": (135.6, -29.8),
    "TAS1": (149.2, -42.1),
    "VIC1": (143.05, -36.92),
}
# The two ends of each link. They are inside the regions they join, so a link shows which regions
# trade. It is not a cable route.
LINKS = {
    "NSW1-QLD1": ((151.0, -31.6), (150.3, -26.4)),
    "VIC1-NSW1": ((146.8, -36.8), (148.8, -33.9)),
    "VIC1-SA1": ((141.45, -35.45), (138.9, -34.6)),
    "NSW1-SA1": ((143.6, -33.0), (138.9, -32.4)),
    "TAS1-VIC1": ((146.7, -41.4), (146.2, -38.0)),
}


def project(lon: float, lat: float, height: float = 0) -> tuple[float, float]:
    """Where a place falls in the picture, on a globe turned so that LOOK is straight up."""
    east, north, centre = math.radians(lon - LOOK[0]), math.radians(lat), math.radians(LOOK[1])
    x = math.cos(north) * math.sin(east)
    y = math.cos(centre) * math.sin(north) - math.sin(centre) * math.cos(north) * math.cos(east)
    z = math.sin(centre) * math.sin(north) + math.cos(centre) * math.cos(north) * math.cos(east)
    x, y, z = x * (1 + height), y * (1 + height), z * (1 + height)
    y, z = y + DISTANCE * math.sin(LEAN), z - 1 - DISTANCE * math.cos(LEAN)
    depth = y * math.sin(LEAN) - z * math.cos(LEAN)
    up = y * math.cos(LEAN) + z * math.sin(LEAN)
    return CENTRE[0] + SCALE * x / depth, CENTRE[1] - SCALE * up / depth


def arc(a: tuple[float, float], b: tuple[float, float], steps: int = 24) -> str:
    """Points along a link, lifted off the ground so that it reads as a line over a border."""
    points = []
    for n in range(steps + 1):
        t = n / steps
        lon, lat = (p + (q - p) * t for p, q in zip(a, b, strict=True))
        points.append("[{:.1f}, {:.1f}]".format(*project(lon, lat, RISE * math.sin(math.pi * t))))
    return f"[{', '.join(points)}]"


def path(geometry) -> str:
    """An SVG path in tenths of a unit, each point given as a step from the last."""
    out = []
    for polygon in getattr(geometry, "geoms", [geometry]):
        for ring in (polygon.exterior, *polygon.interiors):
            points = [(round(10 * x), round(10 * y)) for x, y in ring.coords[:-1]]
            steps = [f"{bx - ax} {by - ay}" for (ax, ay), (bx, by) in pairwise(points)]
            out.append(f"M{points[0][0]} {points[0][1]}l{' '.join(steps)}z")
    return "".join(out).replace(" -", "-")


def main(source: str, target: str) -> None:
    reader = shapefile.Reader(source, encoding="utf-8")
    found = {
        record["name"]: shape(reader.shape(n).__geo_interface__)
        for n, record in enumerate(reader.iterRecords())
        if record["adm0_a3"] == "AUS"
    }
    merged = [shapely.union_all([found[name] for name in names]) for names in STATES.values()]
    # Long straight borders bend in this view, so give them points to bend at.
    merged = [shapely.segmentize(geometry, 0.25) for geometry in merged]
    flat = [
        shapely.transform(geometry, lambda points: [project(*point) for point in points])
        for geometry in merged
    ]
    # Neighbours are simplified together, so that they still share a border.
    flat = shapely.coverage_simplify(flat, 0.8)
    frame = box(*FRAME)
    regions = {}
    for name, geometry in zip(STATES, flat, strict=True):
        parts = [part for part in getattr(geometry, "geoms", [geometry]) if part.area > 9]
        regions[name] = shapely.intersection(MultiPolygon(parts).buffer(0), frame)

    grid = [
        LineString([project(lon, lat / 2) for lat in range(-120, 1)]) for lon in range(90, 201, 5)
    ] + [LineString([project(lon / 2, lat) for lon in range(180, 401)]) for lat in range(-60, 1, 5)]
    lines = ""
    for line in grid:
        cut = shapely.intersection(line.simplify(0.4), frame)
        for part in getattr(cut, "geoms", [cut]):
            if not part.is_empty:
                lines += "M" + "L".join(f"{10 * x:.0f} {10 * y:.0f}" for x, y in part.coords)

    def at(place: tuple[float, float]) -> str:
        x, y = project(*place)
        return f"[{x:.0f}, {y:.0f}]"

    shapes = "".join(f'  {name}: "{path(shape)}",\n' for name, shape in regions.items())
    labels = "".join(f"  {name}: {at(place)},\n" for name, place in LABELS.items())
    arcs = "".join(f'  "{name}": {arc(*ends)},\n' for name, ends in LINKS.items())
    with open(target, "w") as out:
        out.write(
            "// Made by scripts/make_map.py from Natural Earth's public domain boundaries.\n"
            "// Do not edit. Outlines and the grid are in tenths of a unit.\n"
            f"export const SIZE = [{SIZE[0]}, {SIZE[1]}] as const;\n"
            f"export const OUTLINES = {{\n{shapes}}} as const;\n"
            f'export const GRID = "{lines}";\n'
            f"export const LABELS = {{\n{labels}}} as const;\n"
            f"/** Where each link's arc runs, from its first region to its second. */\n"
            f"export const ARCS = {{\n{arcs}}} as const;\n"
            "/** The camera, so that the page can light the globe behind the map. */\n"
            f"export const CAMERA = {{ look: {list(LOOK)}, distance: {DISTANCE}, "
            f"lean: {LEAN:.6f}, scale: {SCALE}, centre: {list(CENTRE)} }} as const;\n"
        )
    for name, shape_ in regions.items():
        print(name, [round(v) for v in shape_.bounds], len(path(shape_)), "characters")


if __name__ == "__main__":
    main(*sys.argv[1:3])
