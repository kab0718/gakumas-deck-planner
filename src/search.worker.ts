import { installPersonal, personal, type PersonalData } from "./catalog.ts";
import { search } from "./planner.ts";
import type { Input } from "./profile.ts";

type Request = { requestId: number; input: Input; personal?: PersonalData };
self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.personal && !personal) installPersonal(data.personal);
  self.postMessage({ requestId: data.requestId, result: search(data.input) });
};
