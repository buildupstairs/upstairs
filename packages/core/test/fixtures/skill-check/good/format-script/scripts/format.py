"""Line up the columns of a Markdown table read from stdin."""

import sys


def main() -> None:
    rows = [line.strip().strip("|").split("|") for line in sys.stdin if line.strip()]
    cells = [[cell.strip() for cell in row] for row in rows]
    widths = [max(len(row[i]) for row in cells if i < len(row)) for i in range(len(cells[0]))]
    for row in cells:
        print("| " + " | ".join(cell.ljust(widths[i]) for i, cell in enumerate(row)) + " |")


if __name__ == "__main__":
    main()
