---
name: pdf-merge-split
description: "Combine multiple PDFs or split into separate files"
version: "1.0"
author: claude-office-skills
license: MIT
---

# Merge and split PDFs

Work locally with the supplied PDFs. Follow the requested file order, page ranges and output names. Ask when a missing choice would change the result. Use new destinations, quote filenames, and start split jobs in an empty output directory.

These commands use one-based page numbers. Replace the sample filenames and ranges with the user’s. In order, they merge two files, extract a contiguous range, select pages in a custom order, reverse a document and split it into groups of three. Create the empty `parts` directory before the last command.

```sh
qpdf --empty --pages "a.pdf" "b.pdf" -- "merged.pdf"
qpdf "a.pdf" --pages "a.pdf" 2-4 -- "range.pdf"
qpdf "a.pdf" --pages "a.pdf" 3,1,z -- "selected.pdf"
qpdf "a.pdf" --pages "a.pdf" z-1 -- "reversed.pdf"
qpdf --split-pages=3 "a.pdf" "parts/group_%d.pdf"
```

For insertion, list each source and range in the desired sequence. For deletion, select the pages to keep. For batch work, apply the requested grouping and name each output separately. Read `qpdf --help` for the options available on this machine.

Check the output page order and filenames. If the request specifies bookmark boundaries, preserved forms or outlines, rotation, protected inputs, or a maximum file size, verify that property on the actual output. Use a suitable local tool for any operation the installed command does not support.
