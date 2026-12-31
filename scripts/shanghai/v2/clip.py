"""cut a shape to a box: GEOS's quick cut, or the exact one where the quick cut gives up on a corner it can't close
(which corner that is depends on the last digit of the coordinates, so it can differ from one machine to the next)"""

import shapely


def clip_rect(g, x0, y0, x1, y1):
    try:
        return shapely.clip_by_rect(g, x0, y0, x1, y1)
    except shapely.errors.GEOSException:
        return shapely.intersection(shapely.make_valid(g), shapely.box(x0, y0, x1, y1))
