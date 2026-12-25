export type ReadIntent={unread:boolean;through:number}
export type LocalRead={sid:string;local?:ReadIntent;owed?:ReadIntent;watermark?:number}
export type ReadResult={watermark?:number;activity:number;moved?:boolean;unsupported?:boolean}
export function readChoice(result:ReadResult,lastActive:number,inFront:boolean,previous?:number,unreadAt?:number){
 const {watermark,activity}=result
 if(watermark==null||watermark<0||result.unsupported||result.moved)return
 if(watermark===0)return !inFront&&previous!==0?'unread':undefined
 // Match the gateway's millisecond rounding allowance. Even a reply in
 // the same second must survive a delayed read from another device.
 // A newer remote event may still be missing from the local transcript.
 const latest=unreadAt!=null && activity<=lastActive ? unreadAt : Math.max(activity,lastActive)
 if(activity>0&&watermark+1>=latest)return 'read'
 if(!inFront&&watermark!==previous)return 'unread'
}
