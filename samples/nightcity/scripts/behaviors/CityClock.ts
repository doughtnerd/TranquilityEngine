import { GameBehavior, Time, behavior } from "myco";
import { cityClock } from "../cityClock";

/** Advances the city's clock (`cityClock`) once a frame; the scene's City node holds it. */
@behavior("nightcity.CityClock")
export class CityClock extends GameBehavior {
  awake(): void {
    cityClock.time = 0;
    cityClock.frame = 0;
  }

  update(): void {
    cityClock.time += cityClock.fixedStep > 0 ? cityClock.fixedStep : Time.deltaTime;
    cityClock.frame++;
  }
}
