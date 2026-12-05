package top.tigerest.catalog;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class CatalogSelectionTest {
    @Test public void followsTheWorkAcrossReorderedResumeResults() throws Exception {
        JSONObject old=new JSONObject("{items:[{id:'old'}],liveHome:[{id:'a'},{id:'b'}],home:[1,0]}");
        JSONObject fresh=new JSONObject("{items:[{id:'b'},{id:'a'}],home:[1,0]}");
        assertEquals(1,CatalogScreen.refreshedPosition(old,fresh,0));
    }
    @Test public void missingWorkFallsBackInsideTheNewRail() throws Exception {
        JSONObject old=new JSONObject("{items:[{id:'a'},{id:'b'}],home:[0,1]}");
        assertEquals(0,CatalogScreen.refreshedPosition(old,new JSONObject("{items:[{id:'c'}],home:[0]}"),1));
        assertEquals(0,CatalogScreen.refreshedPosition(old,new JSONObject("{items:[],home:[]}"),1));
    }
}
