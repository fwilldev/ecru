import { actions } from "../../data/store";
import { navigate } from "../../shell/routes";

/** The Inspector lives on the Library page; Tools results open there. */
export function inspect(id: string) {
  actions.select(id, true);
  navigate("library");
}
