---
name: make-literate
description: Turn a program into a literate program
disable-model-invocation: true
---

A literate program as defined here is a markdown file of the following shape:

<raw>
# Name of the program

Describe what the program does here.

## Entry point

This is a prose block. it is used to explain a process, a rationale, or plainly
what the code blocks around it do. The following is a code block, with a reference:

```c function main(void)
// References are formatted like this: at, left curly brace, name of 
// the other code block, right curly brace. It can appear anywhere
// in a line.
printf( @{message} );
return 0;
```

```c message
"This is a code block. It contains a portion of the actual"
"program."
```

Not every code block has to be paired with a prose block. Often times, code blocks
can appear one after another; it is the user's job after you have converted it
to add additional insight to the resulting literate program.

## Files

Code block names that start with a `/` mean this will be tangled into actual
files in the file system.

```c /main.c
#include <stdio.h>

int main(void)
{
    @{function main(void)}
}
```
</raw>

The person's reasoning cannot be extracted from the program as-is, unless it is
in a comment; if so, extract it into a prose above the relevant code block.

The ordering must be as a person would have explored it: find any root or entry point,
then expand depth-first from what each block directly references. Never define a block
before an earlier block has referenced it.

Give distinct branches or components their own subsections so the reader does not have
to hold unfinished siblings in working memory. Do not bury a helper shared by multiple
subsections inside whichever sibling calls it first; give shared helpers their own
subsection (or place them after the siblings in the parent section).

Everything a person needs to add a feature into the program must be inside one section,
so that they can be edited together, reducing possibility of missing something.

The function body must be separated out into its own code block with the `function fn_name(arg1, arg2, ...)`
name.

ALL of the code blocks that the literate program DIRECTLY tangles to a file, must be
collected into the final section of the literate program.
