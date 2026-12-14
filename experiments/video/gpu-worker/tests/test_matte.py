# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import numpy as np
import pytest

from matte import (
    JobError,
    apply_masks,
    composite,
    js_round,
    modnet_size,
    pack,
    parse_strokes,
    sam_scale,
    stroke_points,
    unpack,
)


def test_packs_round_trip():
    images = [b"\xff\xd8one", b"", b"three"]
    assert [bytes(i) for i in unpack(pack(images))] == images


@pytest.mark.parametrize("buf", [b"", b"NOPE\x00\x00\x00\x00", b"OSTF\x01\x00\x00\x00\x09\x00\x00\x00ab"])
def test_a_bad_pack_is_bad_media(buf):
    with pytest.raises(JobError) as e:
        unpack(buf)
    assert e.value.code == "bad-media"


# The cases of test/sam.test.mjs in experiments/video/ml.
def test_a_stroke_is_asked_about_at_points_spread_along_it():
    line = [(0, 0), (0.1, 0), (0.2, 0), (0.6, 0), (0.9, 0)]
    points = stroke_points(line, 4)
    assert [round(x, 2) for x, _ in points] == [0, 0.3, 0.6, 0.9]
    assert stroke_points([(0.5, 0.5)], 4) == [(0.5, 0.5)]
    assert stroke_points([(0.5, 0.5)] * 5, 4) == [(0.5, 0.5)]


def test_add_brings_in_remove_takes_out_remove_last():
    alpha = np.array([0, 255, 128, 0], dtype=np.uint8)
    add = np.array([255, 0, 0, 255], dtype=np.uint8)
    remove = np.array([0, 255, 0, 255], dtype=np.uint8)
    assert apply_masks(alpha, add, remove).tolist() == [255, 0, 128, 0]
    assert apply_masks(np.array([9], dtype=np.uint8), None, None).tolist() == [9]


def test_the_picture_fills_the_models_square_by_its_longer_side():
    assert sam_scale(2048, 1024) == 0.5
    assert sam_scale(512, 1024) == 1


def test_modnet_sizes_match_transformers_js():
    # Shortest edge to 512, then each side down to a multiple of 32.
    assert modnet_size(720, 404) == (896, 512)
    assert modnet_size(404, 720) == (512, 896)
    assert modnet_size(720, 720) == (512, 512)
    assert modnet_size(1280, 720) == (896, 512)


def test_round_is_javascripts():
    assert [js_round(x) for x in (0.5, 1.5, 2.5, -0.5)] == [1, 2, 3, 0]


def test_composite_keys_out_and_truncates():
    rgb = np.array([[[200, 100, 50], [10, 20, 30], [101, 101, 101]]], dtype=np.uint8)
    alpha = np.array([[255, 0, 128]], dtype=np.uint8)
    out = composite(rgb, alpha)
    assert out[0, 0].tolist() == [200, 100, 50]
    assert out[0, 1].tolist() == [0, 255, 0]
    a = 128 / 255
    expected = [int(101 * a), int(101 * a + 255 * (1 - a)), int(101 * a)]
    assert out[0, 2].tolist() == expected


@pytest.mark.parametrize(
    "strokes",
    [
        "x",
        [{"mode": "paint", "points": [[0, 0]]}],
        [{"mode": "add", "points": []}],
        [{"mode": "add", "points": [[0, "a"]]}],
        [{"mode": "add", "points": [[0, 1, 2]]}],
        [{"mode": "add", "points": [[float("nan"), 0]]}],
    ],
)
def test_bad_strokes_are_refused(strokes):
    with pytest.raises(JobError) as e:
        parse_strokes(strokes)
    assert e.value.code == "bad-strokes"


def test_good_strokes_pass():
    assert parse_strokes(None) == []
    assert parse_strokes([{"mode": "remove", "points": [[0.1, 0.2]]}]) == [
        ("remove", [(0.1, 0.2)])
    ]
