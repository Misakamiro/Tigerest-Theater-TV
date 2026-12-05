package top.tigerest.preview;

import android.app.*;
import android.os.Bundle;
import android.graphics.*;
import android.view.KeyEvent;
import android.widget.TextView;
import org.json.*;
import java.io.*;
import top.tigerest.catalog.CatalogScreen;

public final class PreviewActivity extends Activity {
    private CatalogScreen screen;
    @Override public void onCreate(Bundle state){
        super.onCreate(state);getWindow().getDecorView().setSystemUiVisibility(5894);
        try(InputStream in=getAssets().open("catalog.json");ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] bytes=new byte[8192];int n;while((n=in.read(bytes))!=-1)out.write(bytes,0,n);
            screen=new CatalogScreen(this,new JSONArray(out.toString("UTF-8")),0,5){
                protected Bitmap loadImage(String file) throws IOException{try(InputStream image=getAssets().open(file)){return BitmapFactory.decodeStream(image);}}
                protected void requestLibrary(int index,int offset){}
                protected void activate(JSONObject item,boolean grid){new AlertDialog.Builder(PreviewActivity.this).setTitle(item.optString("name")).setMessage(item.optString("overview")).setPositiveButton("返回",null).show();}
                public void exitHome(){finish();}
            };setContentView(screen.host);
        }catch(Exception ex){TextView error=new TextView(this);error.setText("媒体预览数据不可用");setContentView(error);}
    }
    @Override public boolean dispatchKeyEvent(KeyEvent event){return screen!=null&&screen.dispatchKeyEvent(event)||super.dispatchKeyEvent(event);}
    @Override public void onBackPressed(){if(screen!=null)screen.back();else super.onBackPressed();}
    @Override protected void onDestroy(){if(screen!=null)screen.close();super.onDestroy();}
}
