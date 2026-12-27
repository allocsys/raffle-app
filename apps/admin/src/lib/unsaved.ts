// One flag for "the open screen holds edits that would be lost on navigation".
let unsaved = false;

export const setUnsaved = (value: boolean) => {
  unsaved = value;
};
export const hasUnsaved = () => unsaved;
