"""Class tables of Kirkby's aid classifiers and the label the web system uses for each.

The web system and the detection event schema speak one vocabulary: none, crutches, cane, walker, rollator, wheelchair.
A model speaks its own class ids, and the ids are NOT stable between models (wheelchair is 4 in the five-class model and 6
in the seven-class model). So an adapter must translate through these tables by class NAME, never reuse an id across models.
"""
from __future__ import annotations

# id -> (class name as the model authors write it, label sent to the web system)
FIVE_CLASS: dict[int, tuple[str, str]] = {
    0: ("Walking", "none"),  # walks without an aid
    1: ("Crutches", "crutches"),
    2: ("Cane", "cane"),
    3: ("Walker", "walker"),
    4: ("Wheelchair", "wheelchair"),
}

# The seven-class model splits the rollator by gait (walking or shuffling). For the question "does this person have the
# prescribed aid?" both are a rollator, so both map to one label. The gait part is kept separately (see `gait_of`).
SEVEN_CLASS: dict[int, tuple[str, str]] = {
    0: ("Walking", "none"),
    1: ("Crutches", "crutches"),
    2: ("Cane", "cane"),
    3: ("Walker", "walker"),
    4: ("Rollator walking", "rollator"),
    5: ("Rollator shuffling", "rollator"),
    6: ("Wheelchair", "wheelchair"),
}

TABLES = {5: FIVE_CLASS, 7: SEVEN_CLASS}


def to_label(n_classes: int, class_id: int) -> str:
    """The web label for a class id of the model with `n_classes` classes. Raises for an id the model does not have."""
    table = TABLES.get(n_classes)
    if table is None:
        raise ValueError(f"no class table for a {n_classes}-class model (known: {sorted(TABLES)})")
    if class_id not in table:
        raise ValueError(f"class id {class_id} does not exist in the {n_classes}-class model")
    return table[class_id][1]


def gait_of(n_classes: int, class_id: int) -> str | None:
    """'shuffling' or 'walking' for the two rollator classes of the seven-class model, otherwise None."""
    if n_classes == 7 and class_id in (4, 5):
        return "shuffling" if class_id == 5 else "walking"
    return None


def labels(n_classes: int) -> list[str]:
    """The distinct web labels a model can produce, in a stable order."""
    seen: list[str] = []
    for _, label in TABLES[n_classes].values():
        if label not in seen:
            seen.append(label)
    return seen


def label_of_name(name: str) -> str:
    """The web label for a class NAME as it appears in an exported prediction table (the seven classes of the model
    spec, plus "Unknown" for an abstention). The two rollator classes become one label. A name nobody knows raises:
    a typo in a table must not quietly turn into an abstention."""
    key = name.strip().lower().replace(" ", "").replace("_", "").replace("-", "")
    known = {"walking": "none", "crutches": "crutches", "cane": "cane", "walker": "walker", "rollator": "rollator",
             "rollatorwalking": "rollator", "rollatorshuffling": "rollator", "wheelchair": "wheelchair", "unknown": "unknown"}
    if key not in known:
        raise ValueError(f"unknown aid class name {name!r}; expected one of Walking, Crutches, Cane, Walker, RollatorWalking, RollatorShuffling, Wheelchair, Unknown")
    return known[key]
