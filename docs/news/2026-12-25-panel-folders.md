# Many panels in one GitHub repository

A repository can now hold many panels, each in a folder of its own, and you fetch only those you
name: `skydeck panel add owner/repo/folder`. Without the folder, `skydeck panel add owner/repo` lists
what is there and adds nothing.

`skydeck panel update` turns such a panel off only when something in its own folder changed, not when
another panel of the repository did.
