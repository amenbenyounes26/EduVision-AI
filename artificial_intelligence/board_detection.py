"""Finds the whiteboard in a photo and straightens it (OpenCV)."""
from pathlib import Path

import cv2
import numpy as np

WORK_SIDE = 900


def read_image(path):
    """Unicode-safe read, with the photo's EXIF rotation applied."""
    image = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("L’image n’a pas pu être lue")
    return image


def write_image(path, image, quality=92):
    ok, data = cv2.imencode(Path(path).suffix, image, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise ValueError("L’image n’a pas pu être enregistrée")
    data.tofile(str(path))


def order_corners(points):
    """Top left, top right, bottom right, bottom left."""
    pts = np.asarray(points, np.float32).reshape(4, 2)
    total, diff = pts.sum(1), np.diff(pts, axis=1).ravel()
    return np.array([pts[total.argmin()], pts[diff.argmin()], pts[total.argmax()], pts[diff.argmax()]], np.float32)


def _has_border(quad, gray, reach=12):
    """True when at least three sides follow a visible edge. The outline of a block of text on a plain page has none:
    cropping along it would cut the content."""
    visible = 0
    steps = np.arange(-reach, reach + 1)
    for i in range(4):
        a, b = quad[i], quad[(i + 1) % 4]
        way = (b - a) / (np.linalg.norm(b - a) + 1e-6)
        points = a + np.linspace(0.06, 0.94, 40)[:, None] * (b - a)
        samples = points[:, None, :] + steps[None, :, None] * np.array([-way[1], way[0]])
        x = np.clip(samples[..., 0].round().astype(int), 0, gray.shape[1] - 1)
        y = np.clip(samples[..., 1].round().astype(int), 0, gray.shape[0] - 1)
        profiles = gray[y, x]
        visible += np.mean(np.ptp(profiles.astype(int), axis=1) > 16) >= 0.7
    return visible >= 3


def _score(quad, gray, area):
    """Prefers large, bright, roughly rectangular regions; returns 0 when it cannot be a board."""
    quad = order_corners(quad)
    size = cv2.contourArea(quad)
    if size < 0.12 * area or size > 0.985 * area or not cv2.isContourConvex(quad.astype(np.int32)):
        return 0
    for i in range(4):
        a, b = quad[i - 1] - quad[i], quad[(i + 1) % 4] - quad[i]
        cosine = abs(float(np.dot(a, b)) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-6))
        if cosine > 0.5:          # corners between about 60 and 120 degrees
            return 0
    w = (np.linalg.norm(quad[1] - quad[0]) + np.linalg.norm(quad[2] - quad[3])) / 2
    h = (np.linalg.norm(quad[3] - quad[0]) + np.linalg.norm(quad[2] - quad[1])) / 2
    if not 0.6 < w / max(h, 1) < 5:
        return 0
    mask = np.zeros(gray.shape, np.uint8)
    cv2.fillConvexPoly(mask, quad.astype(np.int32), 255)
    inside = cv2.mean(gray, mask)[0]
    outside = cv2.mean(gray, cv2.bitwise_not(mask))[0]
    contrast = abs(inside - outside) / 255   # white boards are brighter, blackboards darker
    if contrast < 0.06 or not _has_border(quad, gray):
        return 0
    return size / area * (0.6 + contrast)


def find_board(image):
    """Corners of the board in image pixels, or None when no convincing board is visible."""
    scale = WORK_SIDE / max(image.shape[:2])
    small = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else image.copy()
    scale = min(scale, 1)
    gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (7, 7), 0)
    area = gray.shape[0] * gray.shape[1]
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    big = cv2.getStructuringElement(cv2.MORPH_RECT, (25, 25))
    _, bright = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    masks = [cv2.dilate(cv2.Canny(gray, lo, lo * 3), kernel) for lo in (25, 50)]
    masks += [cv2.morphologyEx(m, cv2.MORPH_CLOSE, big) for m in (bright, cv2.bitwise_not(bright))]
    best, best_score = None, 0
    for mask in masks:
        contours, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:8]:
            hull = cv2.convexHull(contour)
            for epsilon in (0.02, 0.035, 0.05):
                quad = cv2.approxPolyDP(hull, epsilon * cv2.arcLength(hull, True), True)
                if len(quad) == 4:
                    score = _score(quad, gray, area)
                    if score > best_score:
                        best, best_score = order_corners(quad), score
                    break
    return None if best is None else best / scale


def straighten(image, corners):
    """Perspective correction from the four corners."""
    quad = order_corners(corners)
    width = int(max(np.linalg.norm(quad[1] - quad[0]), np.linalg.norm(quad[2] - quad[3])))
    height = int(max(np.linalg.norm(quad[3] - quad[0]), np.linalg.norm(quad[2] - quad[1])))
    if width < 40 or height < 40:
        raise ValueError("La zone choisie est trop petite")
    target = np.array([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]], np.float32)
    return cv2.warpPerspective(image, cv2.getPerspectiveTransform(quad, target), (width, height), flags=cv2.INTER_CUBIC)
