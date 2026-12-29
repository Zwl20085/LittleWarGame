/** The telegrams in English: the same moments as the Chinese ones, fewer lines to each (slots: textEventsZh.ts). */
export const TELEGRAMS_EN: Record<string, string> = {
  lossFoot: `
{x} are gone. We were the nearest and could not help.
{p}: {x} fought to the last. Please note their number.
Called for {x} three times. We have stopped calling.
Do not send rations for {x} any more.
{p}: lost {x}. A gap in the line, and the wind in it.
{x} bought us some minutes. We will use them well.`,
  lossTank: `
{p}: {x} hit and burning. Saw nobody get out.
{x} was the first to go in. Now it stands there, first.
Lost {x}. The smoke can be seen for miles.
The last word from {x} was "advance".
{x} is beyond repair. The fitters took off their caps.`,
  lossGun: `
{x} destroyed, crew with it.
{p}: our {x} has gone silent.
The crew of {x} fired their last round first.
Lost {x}. Dig the next one in deeper.`,
  lossTruck: `
{x} did not arrive. Our bread was on it.
{p}: {x} burnt out, the load all over the road.
Lost {x}. Send the next run with an escort.
Nobody gives medals to drivers. Today somebody should.`,
  lossShip: `
{x} has gone down. Oil and lifebelts on the water.
Nothing more on the wireless from {x}.
{x} lost. Send boats while there is light.
The captain of {x} did not leave the bridge.`,
  killFoot: `
{p}: enemy {e} dealt with.
Enemy {e} finished. Nobody cheers, we are all tired.
One {e} less for {f}.
Enemy {e} came to feel us out. We felt back.
Shooting has stopped. We are the ones standing.
Enemy {e} destroyed. {a}% ammunition left.
F:They had pictures of home in their pockets too.`,
  killTank: `
F:Enemy {e} knocked out! The whole section is on its feet!
{p}: enemy {e} on fire, confirmed.
Put it in the book: {e}, one.
However thick the armour, there is a thin place.
Send the medal together with the tins.
It stopped. Then we breathed again. Enemy {e} destroyed.
{p}: a new roadblock, what was a {e}.`,
  killGun: `
Enemy {e} silenced. The way is open.
That wretched {e} has shut up at last.
Enemy {e} was half a minute late in moving.
{p}: {e} destroyed. Tanks may come up.`,
  killTruck: `
Enemy {e} destroyed. {f} will go hungry.
{p}: caught an enemy {e}, full of shells. Quite a sight.
Enemy {e} in the ditch. Pity about the coffee.`,
  killShip: `
S:Enemy {e} is going down! All hands cheering!
Strike one {e} off the chart.
Enemy {e} lifted her stern, and then there was only sea.`,
  rout: `
We cannot hold! We are running!
{p}: they broke, I could not stop them.
First one ran, then everybody. Sorry.
Down to {h}%. Pulling out, orders or no orders.
We left the heavy kit. The men came first.`,
  rally: `
Rallied. Give us a moment.
{h}% present, and we can fight.
Had our cry and our smoke. We can go back now.
Roll called. Shorter than this morning.
We will not run a second time.`,
  pinned: `
Pinned! Cannot lift our heads!
{p}: under heavy fire, no movement possible.
Written lying down. Excuse the hand.
My mess tin has just stopped one meant for me.
Send tanks, or smoke, or both.
There is an ant here. It does not dare to move either.`,
  shelled: `
Shellfire! Everybody down!
{p} is being shelled. The ground is rolling.
Another salvo, closer.
Could our own guns say a word, please?
Between two salvoes: we are still alive.
Number seven was a dud, right by my foot. I love duds.
This field has been ploughed three times. Sow wheat.
The last pot of soup is gone.
The recruit asks when it will stop. Soon, I said.
Strength {h}% after the shelling.`,
  hitFoot: `
That one hurt. {h}% left.
Stretcher! Stretcher here!
{p}: losses rising, still holding.
The wounded will not go back. They say they can still shoot.
Blood on the form, please excuse.`,
  hitTank: `
Hit! It did not go through. My teeth nearly did.
Ricochet! Like living in a bell.
Took one on the hull, {h}%, carrying on.
Fitters, get your torches ready.
Vision block smashed. Driving by feel.`,
  critFoot: `
{h}% left. The ones still standing are the old hands.
Tell my mother I did not let her down.
{p}: if this is the last message, the men did well.
More rifles than men now.
One cigarette going round. One puff each.
I am platoon leader, gunner and medic.`,
  critTank: `
{h}%. This is not a tank, it is a sieve.
Turret jammed. Aiming with the hull.
I can see daylight through the armour.
The crew voted: carry on. Three to two.`,
  ammoLow: `
Ammunition down to {a}%.
{p}: half an hour more of this and it is bayonets.
Send bullets, not leaflets.
{f} does not know we are short. Keep it quiet.
Counted twice, hoped I was wrong: {a}%.`,
  ammoOut: `
Nothing left. Fixing bayonets.
Last round fired. It missed. Sorry.
A rifle is now an expensive stick.
{p}: out of ammunition. The enemy has not noticed yet.
Need ammunition. Need ammunition. Need ammunition.`,
  resupplied: `
Ammunition is here! Kiss the driver!
Supplied, {a}%. We can speak up again.
Opened the crate: bullets, not socks. Hurrah!
Ten minutes later and we would have been writing wills.
Reloaded. We owe them some.`,
  taken: `
{p} is ours!
Flag up over {p}, and the wind is right.
In {p}. They left in a hurry, the stove is still warm.
{p} taken. The men sat down and slept.
We made it to {p}. Tell those who did not.
Found a piano in {p}. Somebody can play.`,
  takenFree: `
Moved into {p}, no resistance.
Nobody was holding {p}. The flag is up.
{p} is ours, not a shot fired.
The baker in {p} is open. The queue is us.
We were first into {p}.`,
  lost: `
{p} is lost. We did what we could.
Out of {p}. We brought the flag.
Did not look back at {p}.
Some of us are still lying in {p}.
Lend them {p} for a few days.`,
  contest: `
Fighting in {p}, room by room.
{p}: we are upstairs, they are downstairs.
Help to {p}, quickly. It is even money.
Every corner in {p} has a muzzle in it.`,
  contestOut: `
Enemy in {p}, send help!
We can see the enemy moving in {p}.
Do not let {p} go like this.`,
  cut: `
Supplies have stopped. No road back.
{p}: nothing comes up to us.
Half rations, full resolve.
Not one truck today. Please find out why.
We are an island.`,
  ring: `
The road behind us is shut and the enemy is all around.
{p}: cut off, enemy close by.
No way back, so no going back.
Open a way in and we will fight our way out.`,
  relinked: `
The road is open! Our people are here!
Back on the map again.
The way is clear. Water first, please.
The first truck had the mail on it.`,
  fresh: `
New unit reporting.
Out of the gate. The boots are still new.
Full strength, damp hands.
Mother gave me gloves. Is it cold at the front?
First telegram. Not sure what one writes. We are here.
Please do not ask how old we are.`,
  foeFoot: `
In action with {f} {e} at {d} m.
{p}: enemy {e}. Neither side gives way.
Firing. {a}% ammunition, {h}% strength.
They change magazines more slowly than we do.
Enemy {e} behind a wall. Thinking how to ask him out.
A quarrel at {d} m, with rifles.
The sergeant calls this negotiating.
Load, aim, fire. Do not think of anything else.
I can see their faces. Very young.
Enemy {e} pinned at {d} m.
Third magazine. They have not changed their minds.
Please repeat the last order, it is loud here.`,
  foeTank: `
Enemy {e} coming at us, {d} m. We have rifles.
{p}: enemy {e}! Send an anti-tank gun!
Rifle fire on it sounds like a kitchen.
Lie still. It cannot see us. Probably.
Its turret is turning. Turning.
Request tanks, or a miracle.`,
  duel: `
Tank against {e}, {d} m!
First one wide. The second will not be.
Keep your front to him!
Loader has set a record. Please note it.
He fired first and missed. Our turn.
{p}: steel on steel.
Ammunition {a}%. Every round has to count.`,
  tankFoot: `
Machine-gunning enemy {e}. Going well.
{p}: enemy {e} went into a house. So, the house.
Infantry, stay close, we are opening the road.
Somebody is knocking on the hull and he is not ours!
Enemy {e} falling back before us.`,
  tankGun: `
Enemy {e} has us in its sight at {d} m. Move!
Muzzle flash in the grass: {e}!
Rush it, it needs seconds to reload!
Guns, please see to that {e}.`,
  mgFire: `
Machine gun firing. Enemy {e} on the ground.
Two barrels changed. They have not had enough.
Short bursts, short bursts.
The jacket is boiling. We could make tea.
{p}: good field of fire, all comers welcome.
Send belts, not speeches.`,
  atFire: `
Gun firing! {e} at {d} m!
Wait for its side. Wait. Fire!
{e} is coming for the gun. Nobody has moved.
Like fishing: patience, and a big hook.
{a}% left, enough for a few of them.`,
  mortarFire: `
Mortars firing, good fall of shot.
Out it goes, count seven, listen.
They think a wall helps.
Baseplate half a foot in the mud. Busy day.`,
  artyFire: `
Battery fire on {f} {e}.
Cotton wool in your ears.
Round on the way, please sign for it.
Add fifty, for effect.
We have never seen the enemy, only his map reference.
The crew talk with their hands now.
Between salvoes somebody writes home. Shaky hand.`,
  salvoFire: `
Rockets away! The sky is on fire!
All gone. Now run, before their guns answer.
The sound frightens us as well.
We do not aim at a man. We aim at a square on the map.`,
  aaPlane: `
Enemy aircraft! Guns firing!
More lead! It is turning!
Black flowers all over the sky.
B:To drop, it must fly straight. We wait for that.`,
  foePlane: `
{p}: enemy aircraft overhead.
It has seen us. I am sure it has seen us.
R:It is circling. The shells come next.
Everybody looked up and forgot to be afraid.`,
  ownPlane: `
One of ours! Caps in the air!
Our aircraft, so low you could count the rivets.
He waggled his wings at us.
Better than any general's speech.`,
  dogfight: `
They are at it up there. Nobody down here remembers to duck.
Round and round, and we cannot tell which is ours.
Cartridge cases falling out of a clear sky.
Get on his tail! As if he could hear us.`,
  foeDown: `
He is burning! He is coming down!
One fewer over our heads. A cheer went all along {p}.
We shouted until he hit the ground. Then it was quiet.
Tell whoever got him that the drinks are on us.`,
  ownDown: `
One of ours, on fire. Jump, man, jump.
Our aircraft down near {p}. Please send someone for the pilot.
He waggled his wings at us not a minute ago.
We are all looking for a parachute.`,
  spotted: `
{p}: {f} {e} at {d} m, not firing yet.
We see enemy {e}. They do not see us.
About {n} enemy units around. Watching.
Enemy {e}. Not sheep, this time we checked.
Let them come a little closer.
Orders, please: shoot, or let them pass?`,
  spottedTank: `
{p}: enemy {e} in sight, {d} m.
Track noise. It is a {e}.
Enemy {e} has no branches on it. Very sure of itself.
The recruit took it for a house, until the house moved.`,
  outnumbered: `
{n} of theirs, {m} of ours.
{p}: outnumbered, send help.
No need to aim. There are too many to miss.
By arithmetic we have lost. Nobody here can count.
Posting our letters now.`,
  upperhand: `
More of us than of them, and they know it.
{p}: we have the upper hand here.
Our turn to push.
Permission to chase them before they settle.`,
  assault: `
Going in!
Last few yards, bayonets!
Run, drop, run. Nearly there.
{p}: storming enemy {e}!
Close quarters. No time to write.`,
  retreat: `
Badly hurt, going back to refit. {h}% left.
{p}: on our way to the rear.
Nobody wants to talk.
The road back is longer than the road up.
Keep our place for us.`,
  withdraw: `
{p}: breaking contact, covering each other.
One step, turn, fire.
Changing position. Not running. Please note.
Falling back, {h}%, still in order.`,
  homeThreat: `
They are nearly at our door. Hold!
Behind us is home. No room to fall back.
Even the clerks have rifles now.
I live in the next street. Not leaving today.
The bells have not stopped.`,
  enemyCapital: `
We can see their capital!
{f}'s chimneys, near enough to count.
One more stretch of road. Do not stop us now.
Lights on in the town. They are not sleeping either.`,
  advance: `
Moving up, no resistance so far.
{p}: advancing, {h}% strength.
More blisters than bullets.
The village ahead is too quiet. Slowing down.
The map says flat. The map lies.
Wild strawberries by the road. Order briefly lost.
A dog has joined us.
Keep your distance, guns love a crowd.`,
  tankMove: `
Column moving, dust everywhere.
{p}: armour on the road.
Forty degrees in here. The commander will not swap seats.
The bridge groaned. It held.
Socks drying on the turret. No photographs.`,
  ride: `
Riding. A hundred times better than walking.
The truck bumps. Breakfast is undecided.
Passed some infantry. Unfriendly looks.
The driver goes as if he owed money.`,
  desant: `
Riding on a tank. Hot seat.
Fine view from up here, for both sides.
The tank saves us ten miles.
A lift to the front, no ticket needed.`,
  houseQuiet: `
{p}: holding a house. The sofa is excellent.
A note from the owner: do not burn the books. We have not.
There is a clock. It frightens us every hour.
Apples in the cellar. Left money on the table.
The cat would not leave. Taken on strength.`,
  woodQuiet: `
In the wood, hidden. Pine needles everywhere.
The birds stopped. Then they went on. Stand down.
The mosquitoes are keener than the enemy.
Hidden so well that our own man stepped on me.`,
  fieldQuiet: `
{p}: waiting, nothing seen.
Rifles clean, bottles full, waiting for orders.
One can hear the bees.
Nothing to report, and reporting it.
We are here. Please do not forget that we are here.
Guns far off, like thunder. Not ours to mind.`,
  tankIdle: `
Engines off, crew cleaning the gun.
{p}: armour in position, ready to go.
Two eggs fried on the engine deck. A bite each.
{h}% strength, {a}% ammunition, waiting for a word.`,
  gunIdle: `
Guns laid, waiting for a target.
{p}: dug in and camouflaged.
We call her Auntie. She is loud.
Ammunition {a}%, neatly stacked.`,
  aaWatch: `
Sky clear. Guns manned.
That is a bird. Calm down.
Stiff necks all round.
Naming clouds.`,
  truckOut: `
Loaded, on the road to the front.
{p}: convoy moving, no enemy.
Hold on up there, we are nearly with you.
Carrying shells, driving as if they were eggs.
The mail rides in the cab.`,
  truckBack: `
Unloaded, going back empty.
They asked for cigarettes. Next time.
One more run, same road.
Only now I notice I have not eaten.`,
  engRoad: `
Shovels all day. One is broken.
{p}: works going on.
The drawing is straight. The ground is not.
Gravel, sleepers, gravel. I dream of gravel.
Please drive slowly over what we have just finished. Generals too.`,
  engBridge: `
Bridging. The current is faster than they said.
Up to the chest in it, and cold.
{p}: bridge work, cover the far bank.
Man overboard. Fished out. Carrying on.`,
  recon: `
{p}: here, and unseen.
Fresh tracks, going toward the front.
We were never here. Please record it so.
Three hours in the grass. One leg asleep.
The sheep did not give us away.`,
  commander: `
{p}: command post set up, line connected.
I have my post here and I am staying.
The coffee is false, the resolve is not.
There are men behind every arrow on this map.
Read the list tonight, name by name.`,
  garrison: `
All quiet in the capital.
Third request for a transfer to the front.
The theatre plays tonight. The tickets went to the wounded.
Sunset from the wall. Worth guarding.`,
  morning: `
Daylight. Dew on the bolts.
The sun is up and so are we.
Mist over everything.
Good morning, HQ. We are still here.`,
  noon: `
Noon. One could bake on a helmet.
Lunch: tins. Yesterday: tins. Tomorrow: guess.
Neither side can be bothered to shoot.
Out of water, if anybody is passing.`,
  dusk: `
Sun down. That is all for today, we hope.
The sky is red, and not all of it is sunset.
Evening roll call. Some names did not answer.
The whole company is looking for a pencil.`,
  letter: `
Letter from home. Read it seven times.
She says she will wait. It is sewn into my coat.
Told mother the food is good. Twelfth lie.
No letter for me. Next time, perhaps.
Parcel: one pair of socks, both left.
Father wrote one line: stand straight.
The dog still waits at the door, they write.`,
  food: `
Meat today. Do not ask.
Peas, ninth day running. Request another theatre of war.
The bread would do under a gun wheel.
The cook says there is beef in it. Search party formed.
A hen walked into the position. It did not walk out.
Hot food today. Please enter it in the history of the war.`,
  joke: `
Challenged a suspect. He answered "moo".
Request leave. Reason: the war is too loud.
My helmet is being used for soup. Enemy, please wait.
Captured one boot. Looking for the other.
The map has come. It is of the last war.
I am not afraid to die. I am afraid the sergeant will sing.
Orders were to keep silent. That is all.
The mule outranks me and will not move.
My birthday. The enemy fired a salute.
The tent leaks. We need not fetch water.`,
  thought: `
After this I shall open a bakery.
Nobody died today. Writing it down.
The stars here are the same ones. I checked.
I am not brave. I just did not leave.
If I do not come back, my brother gets the bicycle.
Please remember our names, not just our number.
I used to be a teacher. I still am.
Dreamt of snow. It was ash.
One stalk of wheat in the crater. We walked round it.`,
  veteran: `
Here since the first day. {h}% of us.
They call me Dad. I am twenty-five.
Old hands do not duck shells. They duck the soup.
No secret to it. We lie down quickly.`,
  longWar: `
The calendar ran out some time ago.
They say it is nearly over. They said so before.
Third pair of soles, two miles of front.
Has peace been held up on the road?`,
  gaining: `
The line is moving, and there is a spring in the step.
Are we winning? Please say it again.
Our colour is spreading on the map. Pretty.
Do not stop us now.`,
  losing: `
Going back again. Nobody talks much.
The line moves, the graves stay.
Tell us the truth, please.
As long as one of us is standing it is not lost.`,
  seaPatrol: `
On patrol. Two-metre swell, stomachs protesting.
Course unchanged, no enemy in sight.
A gull has joined the fleet.
Grey sea, grey sky, no line between them.`,
  seaFight: `
Action stations! Main guns firing!
Hard a-port! Splashes higher than the mast!
Hull at {h}%, all turrets turning.
Bridge windows gone. The captain has not moved.
Water forward. Damage party below.`,
  seaHaul: `
Under way, holds full.
Slow and heavy. Destroyers, stay near.
Flour and shells. Neither likes water.
Land in sight! Cheering in the hold.`,
  lossBigShip: `
{x} is gone. The last we heard of her was her bell.
The sea closed over her as if she had never been there.
The last light to go out was the signal lamp. It said: keep away.`,
  lossRail: `
{x} destroyed. The men who laid the track sat down beside it.
No more thunder from behind us. Everybody looked round.`,
  killBigShip: `
Enemy {e} going down. We cheered, and then we stopped.
Such a big ship, and it took a few minutes.`,
  killRail: `
Enemy {e} silenced. Tonight we sleep.
The track is still there. The gun is not.`,
  refit: `
Made up to strength. The new man sits in his place. Nobody has told him.
Full again. The line is as long as before, the faces are not.
Ready to go back. We left something there.`,
  rocketHit: `
The sky screamed, and then it was everywhere.
Rockets! Do not count them. Get down!
It stopped. We are calling the names now.`,
  missileHit: `
No warning. Then there was nothing over there.
He was in the middle of a sentence. I am still waiting for the rest.
One blow. Only one.`,
  railHit: `
You could park a lorry in the hole. We were next to it.
The ground jumped first. The sound came after.
The worst of it is the time between two shells.`,
  navalHit: `
It comes from the sea. We cannot even reach her smoke.
A flash out there, and a house comes down here.`,
  bombed: `
The bombs came walking, toward us.
I said my sister's name twenty times, face down.
The clock is still on the wall. The rest of the house is not.`,
  raidWarn: `
Air raid warning! {n} of them, coming for {p}.
The siren. Children into the cellar first.
There is a little time. Put your letters inside your coat.`,
  prisoners: `
Prisoners. One of them asks if he may write to his mother.
They put down their rifles. Their hands shook. So did ours.`,
  pactMade: `
Yesterday a target, today a neighbour. Good evening, {f}.
Somebody waved from over there. I waved back. My arm was heavy.`,
  pactEnd: `
{f}: the enemy again. One of them still owes me cigarettes.
We shared a fire with them yesterday. Give me a minute.`,
  sideOut: `
{f} is out of the war. Nobody cheered as much as he had meant to.
One flag taken off the map. It takes one hand.`,
  landed: `
Ashore! The ground does not move, and I cannot stand on it.
We are on land. Put down who jumped first.`,
  landHold: `
{p} is held. The tide went out. We did not.
The beach is ours. Send the next boats, and stretchers.`,
  lastStand: `
I looked left and right. It is only us.
F:The rounds are shared out. The same for each.
They call to us to come out. We are singing.
I am afraid. It is better now that I have written it.`,
  tacticalFire: `
Both away. The truck is lighter. We are not.
Fired. The rest is done up there.`,
  missileFire: `
Away. Half a minute now in which nobody speaks.
The button is light. The other end is not.
I copied the numbers three times. I hope they were right.`,
  railFire: `
One round. The whole train kneels.
Somebody had chalked his brother's name on the shell.`,
  heavyHelp: `
Those are ours! Look up!
Our own shells going over. Like a hand on the shoulder.`,
  shoreFire: `
Speaking for the men ashore, with the main guns.
Tell the infantry: heads down, count to ten, then go.`,
  subFight: `
Torpedoes away. The whole boat is counting.
Fired. Silence. Listen.`,
  craftRun: `
In a minute we shall know what is behind the ramp.
Do not stop when you jump. He has said it three times.
The shore gets bigger. We get smaller.`,
  beachFight: `
The sea behind us will not have us. Forward, then.
Lying in the sand, and the sand is jumping.`,
  foeBomber: `
So many, and in such good order. They have not come to look.
They are over us. We hope they go on, and know where to.`,
  ownBomber: `
Our bombers going over. I counted. I shall count again when they come back.
Hats in the air. One of the crews waved.`,
  mourn: `
I have his water bottle. It is still full.
Now that it is quiet there is nobody on my left.
We drew the rations for {x} too. Nobody touches them.
I am writing to his people. I have written "Dear" four times.`,
  afterBattle: `
It has stopped. My hand has not. I am sitting on it.
One can hear birds. It seems wrong.
First each man feels himself all over. Then he looks to his side.`,
  alone: `
Only us here. Please do not forget that we are.
Answer when you receive this. Anything will do.`,
  missileIdle: `
Waiting for the order. Nobody is wishing for it.
No shooting to be heard here. That is why we do not sleep.`,
  railMove: `
A boy ran beside the train for a long way.
Slowly round the bend. The whole train sighs.`,
  railIdle: `
Sparrows along the barrel.
Standing here like a passenger train that is late.`,
  engRail: `
Sleeper after sleeper. The other end of it is home.
My father laid rails too. They blew his up.`,
  subPatrol: `
So quiet down here, one can hear the others think of home.
Wrote a letter. No post till we surface.
We have forgotten what wind is like.`,
  carrierSea: `
Nobody speaks. Everybody watches the sky.
The galley fire stays lit till they are back.`,
  convoy: `
They are slow. We do not hurry them.
We keep to the outside. Whatever comes meets us first.`,
  troopSea: `
The hold is full of men, and as quiet as if it were empty.
A boy asked how far it is. I said a long way. It is not.`,
  tradeSea: `
No guns aboard. Flour, and a cat.
We are no soldiers. The shells cannot read.`,
  aboard: `
Nobody speaks. We listen to the water.
He was sick, and then he smiled at me. He is eighteen.
No land yet. I want it never to come, and to come soon.`,
};
